import "server-only";
import { getDatabase } from "@/db/server";
import { getIdentity } from "@/modules/identity/server";
import {
  emailBookingEvents,
  emailCancellationEvents,
  reminderBookingEvents,
  reminderLifecycleEvents,
  whatsappBookingEvents,
  whatsappCancellationEvents,
} from "@/modules/notifications/events";
import { createPatientBookingAccess } from "./access";
import { createClinicBookingAvailability } from "./clinic-booking";
import { createContactProtection } from "./contact-protection";
import { createDoctorAppointmentsService } from "./doctor-appointments";
import { createHostedBookingService } from "./hosted";
import { createPatientAppointmentsService } from "./patient-appointments";
import { createPatientCancellationService } from "./patient-cancellation";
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
        await reminderBookingEvents.created?.(tx, event);
      },
    },
  );
}

export function getHostedBookingService() {
  return createHostedBookingService(getDatabase().db, getIdentity().patientAccess);
}

export function getClinicBookingAvailability() {
  return createClinicBookingAvailability(getDatabase().db, getIdentity().access);
}

export function getDoctorAppointmentsService() {
  return createDoctorAppointmentsService(
    getDatabase().db,
    getIdentity().access,
    () => createContactProtection(process.env.BOOKING_DATA_KEY),
    undefined,
    {
      async cancelled(tx, event) {
        await whatsappCancellationEvents.cancelled?.(tx, event);
        await emailCancellationEvents.cancelled?.(tx, event);
        await reminderLifecycleEvents.cancelled?.(tx, event);
      },
      async rescheduled(tx, event) {
        await emailCancellationEvents.rescheduled?.(tx, event);
        await reminderLifecycleEvents.rescheduled?.(tx, event);
      },
      async statusUpdated(tx, event) {
        await reminderLifecycleEvents.statusUpdated?.(tx, event);
      },
    },
  );
}

export function getPatientAppointmentsService() {
  return createPatientAppointmentsService(getDatabase().db, getIdentity().patientAccess);
}

export function getPatientCancellationService() {
  return createPatientCancellationService(getDatabase().db, getIdentity().patientAccess, undefined, {
    async cancelled(tx, event) {
      await whatsappCancellationEvents.cancelled?.(tx, event);
      await reminderLifecycleEvents.cancelled?.(tx, event);
    },
  });
}
