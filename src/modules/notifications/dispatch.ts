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
import { createMetaWhatsApp, readWhatsAppConfig, type MetaConfig, type WhatsAppSender } from "./meta";
import { createMetaCancellationSender, readConversationMetaConfig } from "./meta-conversation";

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

  return async (notification: { appointmentId: string; event: NotificationEvent; channel: NotificationChannel }) => {
    if (notification.channel === "email") return dispatchEmail(notification.appointmentId, notification.event);
    if (notification.event === "appointment_cancelled") return dispatchCancellationWhatsApp(notification.appointmentId);
    if (notification.event === "booking_created") return bookingWhatsApp({ id: notification.appointmentId });
  };
}
