import "server-only";
import { getDatabase } from "@/db/server";
import { getIdentity } from "@/modules/identity/server";
import { emailBookingEvents, whatsappBookingEvents } from "@/modules/notifications/events";
import { createPatientBookingAccess } from "./access";
import { createContactProtection } from "./contact-protection";
import { createBookingService } from "./service";

export function getBookingService() {
  const identity = getIdentity();
  return createBookingService(
    getDatabase().db,
    { ...identity.access, requirePatientAccess: createPatientBookingAccess(identity.patient) },
    createContactProtection(process.env.BOOKING_DATA_KEY),
    undefined,
    {
      async created(tx, event) {
        await whatsappBookingEvents.created?.(tx, event);
        await emailBookingEvents.created?.(tx, event);
      },
    },
  );
}
