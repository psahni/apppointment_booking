import "server-only";
import type { ApplicationDatabase } from "@/db/connection";
import { createContactProtection } from "@/modules/booking/contact-protection";
import type { BookingReceipt, CancellationReceipt } from "@/modules/booking/models";
import { createResendEmailSender, emailDeliveryEnabled } from "./email-provider";
import { createEmailDelivery } from "./email-delivery";

export function createPostBookingEmail(getDatabase: () => ApplicationDatabase, source: Record<string, string | undefined> = process.env) {
  return async (receipt: BookingReceipt) => deliver(getDatabase, receipt.id, "booking_created", source);
}

export function createPostCancellationEmail(getDatabase: () => ApplicationDatabase, source: Record<string, string | undefined> = process.env) {
  return async (receipt: CancellationReceipt) => deliver(getDatabase, receipt.id, "appointment_cancelled", source);
}

export function createPostEmailNotification(getDatabase: () => ApplicationDatabase, source: Record<string, string | undefined> = process.env) {
  return async (appointmentId: string, event: "booking_created" | "appointment_cancelled") => deliver(getDatabase, appointmentId, event, source);
}

async function deliver(getDatabase: () => ApplicationDatabase, appointmentId: string,
  event: "booking_created" | "appointment_cancelled", source: Record<string, string | undefined>) {
  if (!emailDeliveryEnabled(source)) return;
  try {
    const env = source.APP_URL ?? "http://localhost:3000";
    await createEmailDelivery(getDatabase(), createResendEmailSender(source),
      createContactProtection(source.BOOKING_DATA_KEY), env, source)
      .sendForAppointmentEvent(appointmentId, event);
  } catch {
    console.warn(`Appointment ${event} email remains unresolved after commit. appointment=${appointmentId} code=POST_RESPONSE_DELIVERY_FAILED`);
  }
}
