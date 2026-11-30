import "server-only";
import { getDatabase } from "@/db/server";
import { getIdentity } from "@/modules/identity/server";
import { createContactProtection } from "./contact-protection";
import { createDoctorAppointmentsService } from "./doctor-appointments";
import { whatsappCancellationEvents } from "@/modules/notifications/cancellation-events";
import { emailCancellationEvents } from "@/modules/notifications/email-events";

export function getDoctorAppointmentsService() {
  return createDoctorAppointmentsService(getDatabase().db, getIdentity().access, () => createContactProtection(process.env.BOOKING_DATA_KEY), undefined, {
    async cancelled(tx, event) {
      await whatsappCancellationEvents.cancelled?.(tx, event);
      await emailCancellationEvents.cancelled?.(tx, event);
    },
  });
}
