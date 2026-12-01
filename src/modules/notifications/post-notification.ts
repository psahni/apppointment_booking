import "server-only";
import type { ApplicationDatabase } from "@/db/connection";
import { createPostBookingWhatsApp } from "./post-booking";
import { createPostCancellationWhatsApp } from "./post-cancellation";
import { createPostEmailNotification } from "./post-email";

export function createPostNotificationDispatcher(getDatabase: () => ApplicationDatabase, source: Record<string, string | undefined> = process.env) {
  const bookingWhatsApp = createPostBookingWhatsApp(getDatabase, source);
  const cancellationWhatsApp = createPostCancellationWhatsApp(getDatabase, source);
  const email = createPostEmailNotification(getDatabase, source);
  return async (notification: { appointmentId: string; event: "booking_created" | "appointment_cancelled"; channel: "email" | "whatsapp" }) => {
    if (notification.channel === "email") return email(notification.appointmentId, notification.event);
    const receipt = { id: notification.appointmentId, status: "cancelled" as const };
    if (notification.event === "appointment_cancelled") return cancellationWhatsApp(receipt);
    return bookingWhatsApp({ ...receipt, status: "confirmed", startsAt: "", endsAt: "", timezone: "UTC", durationMinutes: 0, bufferBeforeMinutes: 0, bufferAfterMinutes: 0 });
  };
}
