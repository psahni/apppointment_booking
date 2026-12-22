import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isAPIError } from "better-auth/api";
import { getDatabase } from "@/db/server";
import { getClinicService } from "@/modules/clinic/server";
import { readVisitTypes } from "@/modules/clinic/visit-types";
import { emptyConfiguration, timezoneOptions } from "@/modules/clinic/configuration";
import { SignOutButton } from "../sign-out-button";
import { ClinicShell } from "@/components/layout/clinic-shell";
import { SettingsForm } from "./settings-form";
import { VisitTypesManager } from "./visit-types-manager";

export const dynamic = "force-dynamic";

export default async function ClinicSettingsPage() {
  const saved = await getClinicService().get(await headers()).catch((error: unknown) => {
    if (isAPIError(error) && error.status === "UNAUTHORIZED") redirect("/admin");
    if (isAPIError(error) && error.status === "FORBIDDEN") redirect("/admin/workspace");
    throw error;
  });
  const visitTypes = saved ? await readVisitTypes(getDatabase().db) : [];
  return <ClinicShell actions={<SignOutButton />} active="settings" title="Clinic settings" description="Your clinic, your way. Set the details and rhythm of your working week.">
    <VisitTypesManager initial={visitTypes} configured={Boolean(saved)} />
    <SettingsForm initial={saved ?? emptyConfiguration()} timezones={timezoneOptions(saved?.timezone)} />
  </ClinicShell>;
}
