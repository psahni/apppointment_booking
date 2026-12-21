import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { notifications, whatsappConsents, type NotificationChannel, type NotificationEvent } from "@/db/schema/notifications";
import type { BookingTransaction } from "@/modules/booking/events";
import { appointmentEmailQueueEnabled } from "./email-provider";

export const REMINDER_EVENTS = ["reminder_24h", "reminder_2h"] as const;
export type ReminderEvent = (typeof REMINDER_EVENTS)[number];

export const REMINDER_OFFSETS_MS: Record<ReminderEvent, number> = {
  reminder_24h: 24 * 60 * 60 * 1000,
  reminder_2h: 2 * 60 * 60 * 1000,
};

// Skip any reminder whose send time would fire within 15 minutes of booking/rescheduling.
export const REMINDER_GRACE_MS = 15 * 60 * 1000;

const templateNameSchema = z.string().regex(/^[a-z0-9_]+$/);
const templateLanguageSchema = z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/);

export function isReminderEvent(event: NotificationEvent): event is ReminderEvent {
  return event === "reminder_24h" || event === "reminder_2h";
}

export function reminderLeadLabel(event: ReminderEvent): "24 hours" | "2 hours" {
  return event === "reminder_24h" ? "24 hours" : "2 hours";
}

export function readCronSecret(source: Record<string, string | undefined> = process.env): string | null {
  const value = source.CRON_SECRET?.trim();
  return value && value !== "0" ? value : null;
}

export function remindersEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return readCronSecret(source) !== null;
}

export function readWhatsAppReminderTemplate(
  source: Record<string, string | undefined> = process.env,
): { name: string; language: string } | null {
  const rawName = source.WHATSAPP_REMINDER_TEMPLATE_NAME?.trim();
  if (!rawName) return null;
  const rawLanguage = source.WHATSAPP_REMINDER_TEMPLATE_LANGUAGE?.trim()
    || source.WHATSAPP_TEMPLATE_LANGUAGE?.trim()
    || "en";
  const name = templateNameSchema.safeParse(rawName);
  const language = templateLanguageSchema.safeParse(rawLanguage);
  if (!name.success || !language.success) {
    throw new Error("Invalid WhatsApp reminder template configuration. See .env.example.");
  }
  return { name: name.data, language: language.data };
}

export function whatsappRemindersQueueEnabled(source: Record<string, string | undefined> = process.env): boolean {
  if (!remindersEnabled(source) || source.WHATSAPP_ENABLED !== "true") return false;
  try {
    return readWhatsAppReminderTemplate(source) !== null;
  } catch {
    return false;
  }
}

export function computeReminderSchedule(
  startsAt: Date,
  now: Date,
  graceMs = REMINDER_GRACE_MS,
): { event: ReminderEvent; scheduledSendAt: Date }[] {
  const cutoff = now.getTime() + graceMs;
  const due: { event: ReminderEvent; scheduledSendAt: Date }[] = [];
  for (const event of REMINDER_EVENTS) {
    const triggerMs = startsAt.getTime() - REMINDER_OFFSETS_MS[event];
    if (triggerMs > cutoff) {
      due.push({ event, scheduledSendAt: new Date(triggerMs) });
    }
  }
  return due;
}

export async function suppressPendingReminders(
  tx: BookingTransaction,
  appointmentId: string,
  at: Date,
  errorCode = "APPOINTMENT_NO_LONGER_CURRENT",
) {
  await tx.update(notifications)
    .set({ status: "suppressed", errorCode, updatedAt: at })
    .where(and(
      eq(notifications.appointmentId, appointmentId),
      inArray(notifications.event, [...REMINDER_EVENTS]),
      eq(notifications.status, "pending"),
    ));
}

export async function enqueueRemindersForBooking(
  tx: BookingTransaction,
  input: {
    appointmentId: string;
    startsAt: Date;
    at: Date;
    whatsappConsent: boolean;
    source?: Record<string, string | undefined>;
  },
) {
  const source = input.source ?? process.env;
  if (!remindersEnabled(source)) return;
  const schedule = computeReminderSchedule(input.startsAt, input.at);
  if (!schedule.length) return;

  const channels: NotificationChannel[] = [];
  if (appointmentEmailQueueEnabled(source)) channels.push("email");
  if (input.whatsappConsent && whatsappRemindersQueueEnabled(source)) channels.push("whatsapp");
  if (!channels.length) return;

  await tx.insert(notifications).values(
    channels.flatMap((channel) => schedule.map(({ event, scheduledSendAt }) => ({
      channel,
      appointmentId: input.appointmentId,
      event,
      status: "pending" as const,
      scheduledSendAt,
      updatedAt: input.at,
    }))),
  ).onConflictDoNothing();
}

export async function rescheduleRemindersForAppointment(
  tx: BookingTransaction,
  input: {
    appointmentId: string;
    startsAt: Date;
    at: Date;
    source?: Record<string, string | undefined>;
  },
) {
  const source = input.source ?? process.env;
  if (!remindersEnabled(source)) {
    await suppressPendingReminders(tx, input.appointmentId, input.at);
    return;
  }

  const scheduleByEvent = new Map(
    computeReminderSchedule(input.startsAt, input.at).map((item) => [item.event, item.scheduledSendAt]),
  );

  const [consent] = await tx.select({ consented: whatsappConsents.consented, withdrawn: whatsappConsents.withdrawn })
    .from(whatsappConsents)
    .where(eq(whatsappConsents.appointmentId, input.appointmentId));

  const eligibleChannels: Record<NotificationChannel, boolean> = {
    email: appointmentEmailQueueEnabled(source),
    whatsapp: Boolean(consent?.consented && !consent.withdrawn) && whatsappRemindersQueueEnabled(source),
  };

  for (const event of REMINDER_EVENTS) {
    const nextSendAt = scheduleByEvent.get(event);
    for (const channel of ["email", "whatsapp"] as const) {
      if (eligibleChannels[channel] && nextSendAt) {
        await tx.insert(notifications).values({
          channel,
          appointmentId: input.appointmentId,
          event,
          status: "pending",
          attempts: 0,
          scheduledSendAt: nextSendAt,
          updatedAt: input.at,
        }).onConflictDoUpdate({
          target: [notifications.appointmentId, notifications.event, notifications.channel],
          set: {
            status: "pending",
            attempts: 0,
            startedAt: null,
            sentAt: null,
            providerReference: null,
            errorCode: null,
            scheduledSendAt: nextSendAt,
            updatedAt: input.at,
          },
        });
      } else {
        await tx.update(notifications)
          .set({
            status: "suppressed",
            errorCode: nextSendAt ? "APPOINTMENT_NO_LONGER_CURRENT" : "APPOINTMENT_RESCHEDULED_TOO_SOON",
            updatedAt: input.at,
          })
          .where(and(
            eq(notifications.appointmentId, input.appointmentId),
            eq(notifications.event, event),
            eq(notifications.channel, channel),
            eq(notifications.status, "pending"),
          ));
      }
    }
  }
}
