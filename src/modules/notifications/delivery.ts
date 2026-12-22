import "server-only";
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import type { ApplicationDatabase } from "@/db/connection";
import { appointments } from "@/db/schema/booking";
import { notifications, whatsappConsents, type NotificationChannel, type NotificationEvent } from "@/db/schema/notifications";
import type { ContactProtection } from "@/modules/booking/contact-protection";
import { readClinicConfiguration } from "@/modules/clinic/repository";
import { clinicDate } from "@/modules/scheduling/engine";
import { appointmentEmailQueueEnabled, appointmentEmailRecipient, escapeEmailHtml, type EmailSender } from "./email-provider";
import { logWhatsAppFailure, type WhatsAppFailureLogger } from "./logging";
import { isE164Phone, type WhatsAppSender } from "./meta";
import { isReminderEvent, reminderLeadLabel } from "./reminders";

type WhatsAppNotificationEvent = "booking_created" | "appointment_cancelled" | "reminder_24h" | "reminder_2h";
type NotificationRow = typeof notifications.$inferSelect;
type Transaction = Parameters<Parameters<ApplicationDatabase["transaction"]>[0]>[0];
type FailureReporter = (failure: { appointmentId: string; status: "failed" | "uncertain"; code: string }) => void;

type DeliveryOutcome = {
  status: "accepted" | "failed" | "uncertain" | "suppressed";
  providerReference?: string;
  errorCode?: string;
  retryable?: boolean;
};

type PrepareResult<TPayload> =
  | { ok: true; payload: TPayload }
  | { ok: false; status: "suppressed" | "failed"; errorCode: string };

async function dispatchNotification<TPayload>(
  db: ApplicationDatabase,
  options: {
    channel: NotificationChannel;
    appointmentId?: string;
    event?: NotificationEvent;
    clock: () => Date;
    prepare: (tx: Transaction, job: NotificationRow, now: Date) => Promise<PrepareResult<TPayload>>;
    send: (job: NotificationRow, payload: TPayload) => Promise<DeliveryOutcome>;
    report: FailureReporter;
    defaultErrorCode: string;
  },
): Promise<boolean> {
  const { channel, appointmentId, event, clock, prepare, send, report, defaultErrorCode } = options;
  const now = clock();

  // An interrupted send may already have been accepted by the provider; never auto-resend it.
  await db.transaction(async (tx) => {
    const stale = await tx.select().from(notifications).where(and(
      eq(notifications.channel, channel),
      eq(notifications.status, "sending"),
      lte(notifications.updatedAt, new Date(now.getTime() - 60_000)),
      appointmentId ? eq(notifications.appointmentId, appointmentId) : undefined,
    )).for("update", { skipLocked: true });
    for (const job of stale) {
      await tx.update(notifications)
        .set({ status: "uncertain", errorCode: "DELIVERY_INTERRUPTED", updatedAt: now })
        .where(eq(notifications.id, job.id));
    }
  });

  const claimed = await db.transaction(async (tx) => {
    const [job] = await tx.select().from(notifications).where(and(
      eq(notifications.channel, channel),
      eq(notifications.status, "pending"),
      lte(notifications.scheduledSendAt, now),
      appointmentId ? eq(notifications.appointmentId, appointmentId) : undefined,
      event ? eq(notifications.event, event) : undefined,
    )).orderBy(asc(notifications.scheduledSendAt), asc(notifications.id)).limit(1).for("update", { skipLocked: true });
    if (!job) return null;

    const prepared = await prepare(tx, job, now);
    if (!prepared.ok) {
      await tx.update(notifications)
        .set({ status: prepared.status, errorCode: prepared.errorCode, updatedAt: now })
        .where(eq(notifications.id, job.id));
      return { skipped: true as const };
    }

    const attempt = job.attempts + 1;
    await tx.update(notifications)
      .set({ status: "sending", attempts: attempt, startedAt: now, updatedAt: now, errorCode: null })
      .where(eq(notifications.id, job.id));
    return { skipped: false as const, job, payload: prepared.payload, attempt };
  });

  if (!claimed) return false;
  if (claimed.skipped) return true;

  const result = await send(claimed.job, claimed.payload);
  const finished = clock();
  const retry = !appointmentId && result.status === "failed" && Boolean(result.retryable) && claimed.attempt < 3;

  await db.transaction(async (tx) => {
    // Late results from the same attempt can reconcile an interrupted job without reclaiming uncertain work.
    await tx.update(notifications).set({
      status: retry ? "pending" : result.status,
      providerReference: result.providerReference ?? null,
      sentAt: result.status === "accepted" ? finished : null,
      errorCode: result.errorCode ?? null,
      updatedAt: finished,
      ...(retry ? { scheduledSendAt: new Date(finished.getTime() + 60_000 * (2 ** (claimed.attempt - 1))) } : {}),
    }).where(and(
      eq(notifications.id, claimed.job.id),
      inArray(notifications.status, ["sending", "uncertain"]),
      eq(notifications.attempts, claimed.attempt),
    ));
  });

  if (result.status === "failed" || result.status === "uncertain") {
    report({ appointmentId: claimed.job.appointmentId, status: result.status, code: result.errorCode ?? defaultErrorCode });
  }
  return true;
}

export function createWhatsAppDelivery(
  db: ApplicationDatabase,
  sender: WhatsAppSender,
  clock = () => new Date(),
  report: WhatsAppFailureLogger = logWhatsAppFailure,
  recipientForAppointment?: (appointmentId: string) => Promise<string | null>,
  appUrl = process.env.APP_URL,
) {
  async function dispatch(appointmentId?: string, event?: WhatsAppNotificationEvent): Promise<boolean> {
    return dispatchNotification(db, {
      channel: "whatsapp",
      appointmentId,
      event,
      clock,
      report,
      defaultErrorCode: "SEND_FAILED",
      async prepare(tx, job, now) {
        const [consent] = await tx.select().from(whatsappConsents).where(eq(whatsappConsents.appointmentId, job.appointmentId));
        const [visit] = await tx.select({
          startsAt: appointments.startsAt,
          timezone: appointments.timezone,
          status: appointments.status,
          patientCancelledAt: appointments.patientCancelledAt,
          cancelledAt: appointments.cancelledAt,
          whatsappNumberVerified: appointments.whatsappNumberVerified,
          cancellationReason: appointments.cancellationReason,
        }).from(appointments).where(eq(appointments.id, job.appointmentId));
        const isCurrent = job.event === "booking_created" || isReminderEvent(job.event)
          ? visit?.status === "confirmed" && visit.startsAt > now
          : visit?.status === "cancelled" && (visit.patientCancelledAt !== null || visit.cancelledAt !== null) && visit.whatsappNumberVerified;
        if (!consent?.consented || consent.withdrawn || !visit || !isCurrent) {
          return { ok: false, status: "suppressed", errorCode: "INACTIVE_CONSENT_OR_VISIT" };
        }
        let clinic: { clinicName: string; doctorName: string } | undefined;
        if (isReminderEvent(job.event)) {
          const config = await readClinicConfiguration(tx);
          if (!config) {
            return { ok: false, status: "failed", errorCode: "CLINIC_CONFIGURATION_UNAVAILABLE" };
          }
          clinic = { clinicName: config.clinicName, doctorName: config.doctorName };
        }
        return { ok: true, payload: { visit, clinic } };
      },
      async send(job, { visit, clinic }) {
        // Recheck immediately before dispatch; withdrawal cannot recall an in-flight request.
        const [consent] = await db.select().from(whatsappConsents).where(eq(whatsappConsents.appointmentId, job.appointmentId));
        if (!consent?.consented || consent.withdrawn) {
          return { status: "suppressed", errorCode: "CONSENT_WITHDRAWN" };
        }
        if (job.event === "appointment_cancelled" && !recipientForAppointment) {
          return { status: "failed", errorCode: "RECIPIENT_UNAVAILABLE" };
        }
        let to: string | undefined;
        if (recipientForAppointment) {
          try {
            const resolved = await recipientForAppointment(job.appointmentId);
            if (!resolved) {
              return { status: "failed", errorCode: job.event === "appointment_cancelled" ? "RECIPIENT_UNAVAILABLE" : "INVALID_WHATSAPP_RECIPIENT", retryable: false };
            }
            if ((job.event === "booking_created" || isReminderEvent(job.event)) && !isE164Phone(resolved)) {
              return { status: "failed", errorCode: "INVALID_WHATSAPP_RECIPIENT", retryable: false };
            }
            to = resolved;
          } catch {
            return { status: "failed", errorCode: "RECIPIENT_UNAVAILABLE", retryable: false };
          }
        }
        try {
          const event = job.event as WhatsAppNotificationEvent;
          const destination = to || isReminderEvent(job.event)
            ? {
              to,
              event,
              cancellationReason: job.event === "appointment_cancelled"
                ? visit.cancellationReason?.replace(/\s+/g, " ").trim() || "Cancelled at your request."
                : undefined,
              sameDaySlots: job.sameDaySlots ?? [],
              bookingUrl: appUrl ? bookingUrlForDate(appUrl, visit.startsAt, visit.timezone) : undefined,
              clinic,
            }
            : undefined;
          const result = await sender.send(visit, destination);
          return {
            status: result.status,
            providerReference: result.apiMessageId,
            errorCode: result.errorCode,
            retryable: result.retryable,
          };
        } catch {
          return { status: "uncertain", errorCode: "SENDER_INTERRUPTED" };
        }
      },
    });
  }

  return {
    runOnce: (event?: WhatsAppNotificationEvent) => dispatch(undefined, event),
    sendForAppointment: (appointmentId: string) => dispatch(appointmentId),
    sendForAppointmentEvent: (appointmentId: string, event: WhatsAppNotificationEvent) => dispatch(appointmentId, event),
  };
}

const reportEmailFailure: FailureReporter = ({ appointmentId, status, code }) => {
  console.warn(`Appointment email could not be sent or confirmed; appointment state is unchanged. appointment=${appointmentId} status=${status} code=${code}`);
};

export function createEmailDelivery(
  db: ApplicationDatabase,
  sender: EmailSender,
  protection: ContactProtection,
  appUrl = process.env.APP_URL ?? "http://localhost:3000",
  source: Record<string, string | undefined> = process.env,
  clock = () => new Date(),
  report: FailureReporter = reportEmailFailure,
) {
  async function dispatch(appointmentId?: string, event?: NotificationEvent): Promise<boolean> {
    if (!appointmentEmailQueueEnabled(source)) return false;
    return dispatchNotification(db, {
      channel: "email",
      appointmentId,
      event,
      clock,
      report,
      defaultErrorCode: "EMAIL_SEND_FAILED",
      async prepare(tx, job, now) {
        const [visit] = await tx.select({
          id: appointments.id,
          contactCiphertext: appointments.contactCiphertext,
          startsAt: appointments.startsAt,
          endsAt: appointments.endsAt,
          timezone: appointments.timezone,
          durationMinutes: appointments.durationMinutes,
          visitTypeName: appointments.visitTypeName,
          status: appointments.status,
          cancelledAt: appointments.cancelledAt,
          cancelledByStaffId: appointments.cancelledByStaffId,
          cancellationReason: appointments.cancellationReason,
        }).from(appointments).where(eq(appointments.id, job.appointmentId)).for("update");
        const isCurrent = job.event === "booking_created" || isReminderEvent(job.event)
          ? visit?.status === "confirmed" && visit.startsAt > now
          : job.event === "appointment_rescheduled"
            ? visit?.status === "confirmed" && visit.startsAt > now && job.previousStartsAt !== null
            : visit?.status === "cancelled" && visit.cancelledByStaffId !== null && visit.cancelledAt !== null;
        if (!visit || !isCurrent) {
          return { ok: false, status: "suppressed", errorCode: "APPOINTMENT_NO_LONGER_CURRENT" };
        }
        const config = await readClinicConfiguration(tx);
        if (!config) {
          return { ok: false, status: "failed", errorCode: "CLINIC_CONFIGURATION_UNAVAILABLE" };
        }
        return { ok: true, payload: { visit, config } };
      },
      async send(job, { visit, config }) {
        try {
          const contact = protection.decrypt(visit.id, visit.contactCiphertext);
          if (!contact.email?.trim()) {
            return { status: "suppressed", errorCode: "MISSING_PATIENT_EMAIL", retryable: false };
          }
          const message = appointmentEmail(
            job.event,
            visit,
            job.sameDaySlots ?? [],
            config,
            appUrl,
            job.previousStartsAt ? { startsAt: job.previousStartsAt, timezone: job.previousTimezone ?? visit.timezone } : null,
          );
          const idempotencyKey = job.event === "appointment_rescheduled" || isReminderEvent(job.event)
            ? `appointment-${job.event}-${visit.id}-${visit.startsAt.toISOString()}`
            : `appointment-${job.event}-${visit.id}`;
          const result = await sender.send({
            ...message,
            to: appointmentEmailRecipient(contact.email, source),
            idempotencyKey,
          });
          return {
            status: result.status,
            providerReference: result.providerMessageId,
            errorCode: result.errorCode,
            retryable: result.retryable,
          };
        } catch {
          return { status: "uncertain", errorCode: "EMAIL_DISPATCH_INTERRUPTED" };
        }
      },
    });
  }

  return {
    runOnce: (event?: NotificationEvent) => dispatch(undefined, event),
    sendForAppointmentEvent: (id: string, event: NotificationEvent) => dispatch(id, event),
  };
}

function bookingUrlForDate(appUrl: string, startsAt: Date, timezone: string) {
  const url = new URL("/book", appUrl);
  url.searchParams.set("date", clinicDate(startsAt, timezone));
  return url.toString();
}

function appointmentEmail(
  event: NotificationEvent,
  visit: { id: string; startsAt: Date; timezone: string; durationMinutes: number; visitTypeName?: string | null; cancellationReason: string | null },
  sameDaySlots: string[],
  clinic: { clinicName: string; doctorName: string; email: string; phone: string },
  appUrl: string,
  previous: { startsAt: Date; timezone: string } | null = null,
) {
  const formatDate = (value: Date, timezone: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone, dateStyle: "full", timeStyle: "short" }).format(value);
  const date = formatDate(visit.startsAt, visit.timezone);
  const link = bookingUrlForDate(appUrl, visit.startsAt, visit.timezone);
  const contact = clinic.email ? ` at ${clinic.email}` : "";
  const phone = clinic.phone ? ` or ${clinic.phone}` : "";
  const visitTypeLine = visit.visitTypeName ? [`Visit type: ${visit.visitTypeName}.`] : [];
  const lines = event === "booking_created"
    ? [
      `Your appointment with ${clinic.doctorName} at ${clinic.clinicName} is confirmed.`,
      ...visitTypeLine,
      `Date and time: ${date} (${visit.timezone})`,
      `Duration: ${visit.durationMinutes} minutes.`,
      `Booking reference: ${visit.id}.`,
      `For help, contact the clinic${contact}${phone}.`,
    ]
    : isReminderEvent(event)
      ? [
        `Reminder: your appointment with ${clinic.doctorName} at ${clinic.clinicName} is in ${reminderLeadLabel(event)}.`,
        ...visitTypeLine,
        `Date and time: ${date} (${visit.timezone})`,
        `Duration: ${visit.durationMinutes} minutes.`,
        `Booking reference: ${visit.id}.`,
        `If you need to cancel or make changes, contact the clinic${contact}${phone}.`,
      ]
      : event === "appointment_rescheduled"
        ? [
          `Your appointment with ${clinic.doctorName} at ${clinic.clinicName} has been rescheduled.`,
          ...visitTypeLine,
          ...(previous ? [`Previous date and time: ${formatDate(previous.startsAt, previous.timezone)} (${previous.timezone})`] : []),
          `New date and time: ${date} (${visit.timezone})`,
          `Duration: ${visit.durationMinutes} minutes.`,
          `Booking reference: ${visit.id}.`,
          `For help, contact the clinic${contact}${phone}.`,
        ]
        : [
          `Your appointment with ${clinic.doctorName} at ${clinic.clinicName} has been cancelled.`,
          ...visitTypeLine,
          `Cancelled appointment: ${date} (${visit.timezone})`,
          `Reason: ${visit.cancellationReason?.replace(/\s+/g, " ").trim() || "The clinic needs to change this appointment."}`,
          sameDaySlots.length
            ? `Available times on the same day: ${sameDaySlots.join(", ")}. These times are not reserved; choose a slot on the booking page: ${link}`
            : `There are no available times on the same day. Check other dates on the booking page: ${link}`,
          `For help, contact the clinic${contact}${phone}.`,
        ];
  const subject = event === "booking_created"
    ? `Appointment confirmed — ${clinic.clinicName}`
    : isReminderEvent(event)
      ? `Reminder: your appointment is in ${reminderLeadLabel(event)} — ${clinic.clinicName}`
      : event === "appointment_rescheduled"
        ? `Appointment rescheduled — ${clinic.clinicName}`
        : `Appointment cancelled — ${clinic.clinicName}`;
  return {
    subject,
    text: `Hello,\n\n${lines.join("\n\n")}\n\nThank you,\n${clinic.clinicName}`,
    html: `<p>Hello,</p>${lines.map((line) => `<p>${escapeEmailHtml(line)}</p>`).join("")}<p>Thank you,<br>${escapeEmailHtml(clinic.clinicName)}</p>`,
  };
}
