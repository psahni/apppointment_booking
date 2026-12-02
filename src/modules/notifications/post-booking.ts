import "server-only";
import { and, eq } from "drizzle-orm";
import type { ApplicationDatabase } from "@/db/connection";
import type { BookingReceipt } from "@/modules/booking/models";
import { notifications } from "@/db/schema/notifications";
import { createWhatsAppDelivery } from "./delivery";
import { logWhatsAppFailure, type WhatsAppFailureLogger } from "./logging";
import { createMetaWhatsApp, readWhatsAppConfig, type MetaConfig, type WhatsAppSender } from "./meta";

export const REQUEST_SEND_TIMEOUT_MS = 3_000;
export function createPostBookingWhatsApp(
  getDatabase: () => ApplicationDatabase,
  source: Record<string, string | undefined> = process.env,
  getSender: (config: MetaConfig) => WhatsAppSender = (config) => createMetaWhatsApp(config, fetch, REQUEST_SEND_TIMEOUT_MS),
  report: WhatsAppFailureLogger = logWhatsAppFailure,
  clock = () => new Date(),
) {
  return async (receipt: BookingReceipt): Promise<void> => {
    let config: MetaConfig | null;
    try {
      config = readWhatsAppConfig(source);
    } catch {
      // Configuration errors happen before a provider call, so staff can safely retry
      // this definite failure after correcting Preview settings.
      try {
        await getDatabase().update(notifications).set({ status: "failed", errorCode: "WHATSAPP_CONFIGURATION_INVALID", updatedAt: clock() })
          .where(and(eq(notifications.appointmentId, receipt.id), eq(notifications.channel, "whatsapp"), eq(notifications.status, "pending")));
      } catch { /* Preserve the booking response even if failure state cannot be saved. */ }
      report({ appointmentId: receipt.id, status: "failed", code: "WHATSAPP_CONFIGURATION_INVALID" });
      return;
    }
    if (!config) return;
    try {
      // Process only this committed appointment, never drain other patients' jobs.
      await createWhatsAppDelivery(getDatabase(), getSender(config), clock, report).sendForAppointmentEvent(receipt.id, "booking_created");
    } catch {
      // Includes misconfiguration and result-persistence failures after COMMIT.
      // A possibly accepted send is not retried automatically; its saved claim
      // becomes uncertain on recovery. Do not expose the original error.
      report({ appointmentId: receipt.id, status: "uncertain", code: "REQUEST_DELIVERY_FAILED" });
    }
  };
}
