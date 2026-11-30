import "server-only";
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import type { ApplicationDatabase } from "@/db/connection";
import { appointments } from "@/db/schema/booking";
import { emailAttempts, emailNotifications } from "@/db/schema/notifications";
import type { ContactProtection } from "@/modules/booking/contact-protection";
import { clinicDate } from "@/modules/scheduling/engine";
import { readClinicConfiguration } from "@/modules/clinic/repository";
import { emailDeliveryEnabled, escapeEmailHtml, type EmailSender, type EmailSendResult } from "./email-provider";

type EmailFailureReporter = (failure: { appointmentId: string; status: "failed" | "uncertain"; code: string }) => void;
const reportEmailFailure: EmailFailureReporter = ({ appointmentId, status, code }) => {
  console.warn(`Appointment email could not be sent or confirmed; appointment state is unchanged. appointment=${appointmentId} status=${status} code=${code}`);
};

export function createEmailDelivery(db: ApplicationDatabase, sender: EmailSender, protection: ContactProtection,
  appUrl = process.env.APP_URL ?? "http://localhost:3000", source: Record<string, string | undefined> = process.env,
  clock = () => new Date(), report: EmailFailureReporter = reportEmailFailure) {
  async function dispatch(appointmentId?: string, event?: "booking_created" | "appointment_cancelled"): Promise<boolean> {
    if (!emailDeliveryEnabled(source)) return false;
    const now = clock();
    // An interrupted request may have been accepted by Resend. Keep it unresolved instead of blindly duplicating it.
    await db.transaction(async (tx) => {
      const stale = await tx.select().from(emailNotifications).where(and(eq(emailNotifications.status, "sending"),
        lte(emailNotifications.updatedAt, new Date(now.getTime() - 60_000)), appointmentId ? eq(emailNotifications.appointmentId, appointmentId) : undefined))
        .for("update", { skipLocked: true });
      for (const job of stale) {
        await tx.update(emailNotifications).set({ status: "uncertain", errorCode: "DELIVERY_INTERRUPTED", updatedAt: now }).where(eq(emailNotifications.id, job.id));
        await tx.update(emailAttempts).set({ status: "uncertain", errorCode: "DELIVERY_INTERRUPTED", finishedAt: now })
          .where(and(eq(emailAttempts.notificationId, job.id), eq(emailAttempts.number, job.attempts)));
      }
    });
    const claimed = await db.transaction(async (tx) => {
      const [job] = await tx.select().from(emailNotifications).where(and(eq(emailNotifications.status, "pending"), lte(emailNotifications.availableAt, now),
        appointmentId ? eq(emailNotifications.appointmentId, appointmentId) : undefined, event ? eq(emailNotifications.event, event) : undefined))
        .orderBy(asc(emailNotifications.availableAt), asc(emailNotifications.id)).limit(1).for("update", { skipLocked: true });
      if (!job) return null;
      const [visit] = await tx.select({ id: appointments.id, contactCiphertext: appointments.contactCiphertext, startsAt: appointments.startsAt,
        endsAt: appointments.endsAt, timezone: appointments.timezone, durationMinutes: appointments.durationMinutes, status: appointments.status, cancelledAt: appointments.cancelledAt,
        cancelledByStaffId: appointments.cancelledByStaffId, cancellationReason: appointments.cancellationReason })
        .from(appointments).where(eq(appointments.id, job.appointmentId)).for("update");
      const current = job.event === "booking_created"
        ? visit?.status === "confirmed" && visit.startsAt > now
        : visit?.status === "cancelled" && visit.cancelledByStaffId !== null && visit.cancelledAt !== null;
      if (!visit || !current) {
        await tx.update(emailNotifications).set({ status: "suppressed", errorCode: "APPOINTMENT_NO_LONGER_CURRENT", updatedAt: now }).where(eq(emailNotifications.id, job.id));
        return { suppressed: true as const };
      }
      const config = await readClinicConfiguration(tx);
      if (!config) {
        await tx.update(emailNotifications).set({ status: "failed", errorCode: "CLINIC_CONFIGURATION_UNAVAILABLE", updatedAt: now }).where(eq(emailNotifications.id, job.id));
        return { suppressed: true as const };
      }
      const number = job.attempts + 1;
      await tx.update(emailNotifications).set({ status: "sending", attempts: number, updatedAt: now, errorCode: null }).where(eq(emailNotifications.id, job.id));
      const [attempt] = await tx.insert(emailAttempts).values({ notificationId: job.id, number, status: "sending", startedAt: now }).returning({ id: emailAttempts.id });
      return { suppressed: false as const, job, attempt, visit, config, number };
    });
    if (!claimed) return false;
    if (claimed.suppressed) return true;
    let result: EmailSendResult;
    try {
      const contact = protection.decrypt(claimed.visit.id, claimed.visit.contactCiphertext);
      const message = appointmentEmail(claimed.job.event, claimed.visit, claimed.job.sameDaySlots ?? [], claimed.config, appUrl);
      result = await sender.send({ ...message, to: contact.email,
        idempotencyKey: `appointment-${claimed.job.event}-${claimed.visit.id}` });
    } catch {
      result = { status: "uncertain", errorCode: "EMAIL_DISPATCH_INTERRUPTED" };
    }
    const finished = clock(), retry = !appointmentId && result.status === "failed" && result.retryable && claimed.number < 3;
    await db.transaction(async (tx) => {
      const updated = await tx.update(emailNotifications).set({ status: retry ? "pending" : result.status,
        providerMessageId: result.providerMessageId ?? null, errorCode: result.errorCode ?? null,
        updatedAt: finished, availableAt: new Date(finished.getTime() + 60_000 * claimed.number) })
        .where(and(eq(emailNotifications.id, claimed.job.id), inArray(emailNotifications.status, ["sending", "uncertain"]), eq(emailNotifications.attempts, claimed.number)))
        .returning({ id: emailNotifications.id });
      if (updated.length) await tx.update(emailAttempts).set({ status: result.status, finishedAt: finished,
        providerMessageId: result.providerMessageId ?? null, errorCode: result.errorCode ?? null }).where(eq(emailAttempts.id, claimed.attempt.id));
    });
    if (result.status === "failed" || result.status === "uncertain") report({ appointmentId: claimed.visit.id, status: result.status, code: result.errorCode ?? "EMAIL_SEND_FAILED" });
    return true;
  }
  return { runOnce: (event?: "booking_created" | "appointment_cancelled") => dispatch(undefined, event),
    sendForAppointmentEvent: (id: string, event: "booking_created" | "appointment_cancelled") => dispatch(id, event) };
}

function appointmentEmail(event: "booking_created" | "appointment_cancelled", visit: { id: string; startsAt: Date; timezone: string; durationMinutes: number; cancellationReason: string | null }, sameDaySlots: string[], clinic: { clinicName: string; doctorName: string; email: string; phone: string }, appUrl: string) {
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: visit.timezone, dateStyle: "full", timeStyle: "short" }).format(visit.startsAt);
  const link = new URL("/book", appUrl);
  link.searchParams.set("date", clinicDate(visit.startsAt, visit.timezone));
  const contact = clinic.email ? ` at ${clinic.email}` : "";
  const phone = clinic.phone ? ` or ${clinic.phone}` : "";
  const lines = event === "booking_created"
    ? [`Your appointment with ${clinic.doctorName} at ${clinic.clinicName} is confirmed.`, `Date and time: ${date} (${visit.timezone})`, `Duration: ${visit.durationMinutes} minutes.`, `Booking reference: ${visit.id}.`, `For help, contact the clinic${contact}${phone}.`]
    : [`Your appointment with ${clinic.doctorName} at ${clinic.clinicName} has been cancelled.`, `Cancelled appointment: ${date} (${visit.timezone})`, `Reason: ${visit.cancellationReason?.replace(/\s+/g, " ").trim() || "The clinic needs to change this appointment."}`,
      sameDaySlots.length ? `Available times on the same day: ${sameDaySlots.join(", ")}. These times are not reserved; choose a slot on the booking page: ${link.toString()}` : `There are no available times on the same day. Check other dates on the booking page: ${link.toString()}`,
      `For help, contact the clinic${contact}${phone}.`];
  return { subject: event === "booking_created" ? `Appointment confirmed — ${clinic.clinicName}` : `Appointment cancelled — ${clinic.clinicName}`,
    text: `Hello,\n\n${lines.join("\n\n")}\n\nThank you,\n${clinic.clinicName}`,
    html: `<p>Hello,</p>${lines.map((line) => `<p>${escapeEmailHtml(line)}</p>`).join("")}<p>Thank you,<br>${escapeEmailHtml(clinic.clinicName)}</p>` };
}
