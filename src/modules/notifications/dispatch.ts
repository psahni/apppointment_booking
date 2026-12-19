import "server-only";
import { and, eq } from "drizzle-orm";
import type { ApplicationDatabase } from "@/db/connection";
import { appointments } from "@/db/schema/booking";
import { notifications, type NotificationChannel, type NotificationEvent } from "@/db/schema/notifications";
import { createContactProtection } from "@/modules/booking/contact-protection";
import type { BookingReceipt } from "@/modules/booking/models";
import { createEmailDelivery, createWhatsAppDelivery } from "./delivery";
import { appointmentEmailQueueEnabled, createResendEmailSender, localEmailPreviewEnabled } from "./email-provider";
import { createLocalPreviewEmailSender } from "@/platform/local-auth-mailer";
import { logWhatsAppFailure, type WhatsAppFailureLogger } from "./logging";
import { createMetaReminderWhatsApp, createMetaWhatsApp, readWhatsAppConfig, type MetaConfig, type WhatsAppSender } from "./meta";
import { createMetaCancellationSender, readConversationMetaConfig } from "./meta-conversation";
import { isReminderEvent, readWhatsAppReminderTemplate, REMINDER_EVENTS, remindersEnabled, type ReminderEvent } from "./reminders";

export const REQUEST_SEND_TIMEOUT_MS = 3_000;

function createAppointmentPhoneResolver(db: ApplicationDatabase, protection: ReturnType<typeof createContactProtection>) {
  return async (id: string) => {
    const [appointment] = await db.select({ contactCiphertext: appointments.contactCiphertext })
      .from(appointments).where(eq(appointments.id, id));
    return appointment ? protection.decrypt(id, appointment.contactCiphertext).phone : null;
  };
}

export function createPostBookingWhatsApp(
  getDatabase: () => ApplicationDatabase,
  source: Record<string, string | undefined> = process.env,
  getSender: (config: MetaConfig) => WhatsAppSender = (config) => createMetaWhatsApp(config, fetch, REQUEST_SEND_TIMEOUT_MS),
  report: WhatsAppFailureLogger = logWhatsAppFailure,
  clock = () => new Date(),
) {
  return async (receipt: Pick<BookingReceipt, "id">): Promise<void> => {
    let config: MetaConfig | null;
    let protection: ReturnType<typeof createContactProtection> | undefined;
    try {
      config = readWhatsAppConfig(source);
      if (config && config.recipientMode === "dynamic" && !config.fixedRecipient) {
        protection = createContactProtection(source.BOOKING_DATA_KEY);
      }
    } catch {
      // Configuration errors happen before a provider call, so staff can safely retry after fixing settings.
      try {
        await getDatabase().update(notifications)
          .set({ status: "failed", errorCode: "WHATSAPP_CONFIGURATION_INVALID", updatedAt: clock() })
          .where(and(eq(notifications.appointmentId, receipt.id), eq(notifications.channel, "whatsapp"), eq(notifications.status, "pending")));
      } catch { /* Preserve the booking response even if failure state cannot be saved. */ }
      report({ appointmentId: receipt.id, status: "failed", code: "WHATSAPP_CONFIGURATION_INVALID" });
      return;
    }
    if (!config) return;
    try {
      const db = getDatabase();
      const resolveRecipient = protection ? createAppointmentPhoneResolver(db, protection) : undefined;
      await createWhatsAppDelivery(db, getSender(config), clock, report, resolveRecipient).sendForAppointmentEvent(receipt.id, "booking_created");
    } catch {
      report({ appointmentId: receipt.id, status: "uncertain", code: "REQUEST_DELIVERY_FAILED" });
    }
  };
}

export function createPostNotificationDispatcher(
  getDatabase: () => ApplicationDatabase,
  source: Record<string, string | undefined> = process.env,
  report: WhatsAppFailureLogger = logWhatsAppFailure,
  clock = () => new Date(),
) {
  const bookingWhatsApp = createPostBookingWhatsApp(getDatabase, source, undefined, report, clock);

  async function dispatchEmail(appointmentId: string, event: NotificationEvent) {
    if (!appointmentEmailQueueEnabled(source)) return;
    try {
      const appUrl = source.APP_URL ?? "http://localhost:3000";
      const sender = localEmailPreviewEnabled(source) ? createLocalPreviewEmailSender() : createResendEmailSender(source);
      await createEmailDelivery(
        getDatabase(),
        sender,
        createContactProtection(source.BOOKING_DATA_KEY),
        appUrl,
        source,
        clock,
      ).sendForAppointmentEvent(appointmentId, event);
    } catch {
      console.warn(`Appointment ${event} email remains unresolved after commit. appointment=${appointmentId} code=POST_RESPONSE_DELIVERY_FAILED`);
    }
  }

  async function dispatchCancellationWhatsApp(appointmentId: string) {
    try {
      const config = readConversationMetaConfig(source);
      if (!config) return;
      const db = getDatabase();
      const resolveRecipient = createAppointmentPhoneResolver(db, createContactProtection(source.BOOKING_DATA_KEY));
      await createWhatsAppDelivery(db, createMetaCancellationSender(config, fetch, REQUEST_SEND_TIMEOUT_MS), clock, report, resolveRecipient)
        .sendForAppointmentEvent(appointmentId, "appointment_cancelled");
    } catch {
      report({ appointmentId, status: "uncertain", code: "CANCELLATION_DELIVERY_FAILED" });
    }
  }

  async function dispatchReminderWhatsApp(appointmentId: string, event: ReminderEvent) {
    try {
      const config = readWhatsAppConfig(source);
      const template = readWhatsAppReminderTemplate(source);
      if (!config || !template) return;
      const db = getDatabase();
      const resolveRecipient = config.recipientMode === "dynamic" && !config.fixedRecipient
        ? createAppointmentPhoneResolver(db, createContactProtection(source.BOOKING_DATA_KEY))
        : undefined;
      await createWhatsAppDelivery(db, createMetaReminderWhatsApp(config, template, fetch, REQUEST_SEND_TIMEOUT_MS), clock, report, resolveRecipient)
        .sendForAppointmentEvent(appointmentId, event);
    } catch {
      report({ appointmentId, status: "uncertain", code: "REMINDER_DELIVERY_FAILED" });
    }
  }

  return async (notification: { appointmentId: string; event: NotificationEvent; channel: NotificationChannel }) => {
    if (notification.channel === "email") return dispatchEmail(notification.appointmentId, notification.event);
    if (notification.event === "appointment_cancelled") return dispatchCancellationWhatsApp(notification.appointmentId);
    if (notification.event === "booking_created") return bookingWhatsApp({ id: notification.appointmentId });
    if (isReminderEvent(notification.event)) return dispatchReminderWhatsApp(notification.appointmentId, notification.event);
  };
}

export type DueNotificationsResult = { email: number; whatsapp: number };

export async function runDueNotifications(
  getDatabase: () => ApplicationDatabase,
  source: Record<string, string | undefined> = process.env,
  options: {
    batchLimit?: number;
    clock?: () => Date;
    report?: WhatsAppFailureLogger;
    request?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<DueNotificationsResult> {
  const batchLimit = Math.max(1, Math.min(options.batchLimit ?? 25, 100));
  const clock = options.clock ?? (() => new Date());
  const report = options.report ?? logWhatsAppFailure;
  const request = options.request ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const db = getDatabase();
  const appUrl = source.APP_URL ?? "http://localhost:3000";

  let emailCount = 0;
  if (appointmentEmailQueueEnabled(source)) {
    const sender = localEmailPreviewEnabled(source) ? createLocalPreviewEmailSender() : createResendEmailSender(source, request);
    const delivery = createEmailDelivery(db, sender, createContactProtection(source.BOOKING_DATA_KEY), appUrl, source, clock);
    if (remindersEnabled(source)) {
      for (let i = 0; i < batchLimit; i++) {
        if (!await delivery.runOnce()) break;
        emailCount++;
      }
    } else {
      for (const event of ["booking_created", "appointment_cancelled", "appointment_rescheduled"] as const) {
        while (emailCount < batchLimit && await delivery.runOnce(event)) {
          emailCount++;
        }
      }
    }
  }

  let whatsappCount = 0;
  let phoneResolver: ((appointmentId: string) => Promise<string | null>) | undefined;
  const getPhoneResolver = () => {
    phoneResolver ??= createAppointmentPhoneResolver(db, createContactProtection(source.BOOKING_DATA_KEY));
    return phoneResolver;
  };

  let bookingConfig: MetaConfig | null = null;
  try {
    bookingConfig = readWhatsAppConfig(source);
  } catch {
    bookingConfig = null;
  }

  if (bookingConfig && whatsappCount < batchLimit) {
    const resolveRecipient = bookingConfig.recipientMode === "dynamic" && !bookingConfig.fixedRecipient
      ? getPhoneResolver()
      : undefined;
    const bookingDelivery = createWhatsAppDelivery(
      db,
      createMetaWhatsApp(bookingConfig, request, timeoutMs),
      clock,
      report,
      resolveRecipient,
      appUrl,
    );
    while (whatsappCount < batchLimit && await bookingDelivery.runOnce("booking_created")) {
      whatsappCount++;
    }

    let reminderTemplate: { name: string; language: string } | null = null;
    try {
      reminderTemplate = readWhatsAppReminderTemplate(source);
    } catch {
      reminderTemplate = null;
    }
    if (remindersEnabled(source) && reminderTemplate && whatsappCount < batchLimit) {
      const reminderDelivery = createWhatsAppDelivery(
        db,
        createMetaReminderWhatsApp(bookingConfig, reminderTemplate, request, timeoutMs),
        clock,
        report,
        resolveRecipient,
        appUrl,
      );
      for (const event of REMINDER_EVENTS) {
        while (whatsappCount < batchLimit && await reminderDelivery.runOnce(event)) {
          whatsappCount++;
        }
      }
    }
  }

  let conversationConfig: ReturnType<typeof readConversationMetaConfig> = null;
  try {
    conversationConfig = readConversationMetaConfig(source);
  } catch {
    conversationConfig = null;
  }
  if (conversationConfig && whatsappCount < batchLimit) {
    const cancelDelivery = createWhatsAppDelivery(
      db,
      createMetaCancellationSender(conversationConfig, request, timeoutMs),
      clock,
      report,
      getPhoneResolver(),
      appUrl,
    );
    while (whatsappCount < batchLimit && await cancelDelivery.runOnce("appointment_cancelled")) {
      whatsappCount++;
    }
  }

  return { email: emailCount, whatsapp: whatsappCount };
}
