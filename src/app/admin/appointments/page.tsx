import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isAPIError } from "better-auth/api";
import { ClinicShell } from "@/components/layout/clinic-shell";
import { getDoctorAppointmentsService } from "@/modules/booking/server";
import { appointmentTabSchema, doctorDateSchema } from "@/modules/booking/doctor-models";
import { getIdentity } from "@/modules/identity/server";
import { Button } from "@/components/ui/button";
import { SchedulingError } from "@/modules/scheduling/models";
import { SignOutButton } from "../sign-out-button";
import { DoctorAppointments } from "./doctor-appointments";
import { getDatabase } from "@/db/server";
import { readWhatsAppTokenHealth } from "@/modules/notifications/token-health";
import { WhatsAppTokenBanner } from "../whatsapp-token-banner";

export const dynamic = "force-dynamic";

export default async function AppointmentsPage({ searchParams }: { searchParams: Promise<{ date?: string; status?: string }> }) {
  const params = await searchParams, selectedTab = appointmentTabSchema.parse(params.status);
  const query = doctorDateSchema.safeParse(params.date);
  const requestHeaders = await headers(), service = getDoctorAppointmentsService();
  const principal = await getIdentity().access.requireClinicAccess(requestHeaders).catch((error: unknown) => {
    if (isAPIError(error) && (error.status === "UNAUTHORIZED" || error.status === "FORBIDDEN")) redirect("/admin");
    throw error;
  });
  const { initial, dateError } = await service.view(requestHeaders, query.success ? query.data : undefined)
    .then((initial) => ({ initial, dateError: query.success ? "" : "Choose a valid calendar date. Showing today’s appointments." }))
    .catch(async (error: unknown) => {
    if (isAPIError(error) && error.status === "UNAUTHORIZED") redirect("/admin");
    if (isAPIError(error) && error.status === "FORBIDDEN") redirect("/admin/workspace");
    if (error instanceof SchedulingError && error.statusCode === 400) {
      return { initial: await service.view(requestHeaders), dateError: `${error.message} Showing today’s appointments.` };
    }
    throw error;
  });
  const tokenHealth = principal.role === "admin" ? await readWhatsAppTokenHealth(getDatabase().db) : null;
  return <ClinicShell admin={principal.role === "admin"} active="appointments" title="Appointments" description="Review your clinic day and manage upcoming visits." actions={<SignOutButton />}>
    <WhatsAppTokenBanner health={tokenHealth} />
    <Button asChild className="mb-5"><Link href="/admin/book">Book appointment</Link></Button>
    {dateError && <p role="alert" className="mb-4 text-sm text-red-800">{dateError}</p>}
    {initial.configured ? <DoctorAppointments initial={initial} selectedTab={selectedTab} /> : <section className="ui-panel"><h2 className="text-lg font-semibold">Set up your clinic first</h2><p className="ui-hint mt-2 mb-4">Choose a clinic timezone and weekly hours before reviewing appointments.</p>{principal.role === "admin" ? <Link href="/admin/settings" className="font-medium text-primary underline">Clinic settings</Link> : <p className="ui-hint">Ask your doctor to complete clinic setup.</p>}</section>}
  </ClinicShell>;
}
