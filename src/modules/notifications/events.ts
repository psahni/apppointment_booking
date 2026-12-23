import "server-only";
import { and, eq, gt, lt } from "drizzle-orm";
import type { BookingCancellationEvents, BookingEvents, BookingTransaction } from "@/modules/booking/events";
import { appointments } from "@/db/schema/booking";
import { notifications, whatsappConsents } from "@/db/schema/notifications";
import { dayOverrides, reservations } from "@/db/schema/scheduling";
import { readClinicConfiguration } from "@/modules/clinic/repository";
import { readActiveVisitTypes } from "@/modules/clinic/visit-types";
import { clinicDate, dayBounds, generateSlotChoices } from "@/modules/scheduling/engine";
import { appointmentEmailQueueEnabled } from "./email-provider";
import { enqueueRemindersForBooking, rescheduleRemindersForAppointment, suppressPendingReminders } from "./reminders";

async function computeSameDaySlots(tx: BookingTransaction, startsAt: Date, durationMinutes: number, at: Date): Promise<string[]> {
  const config = await readClinicConfiguration(tx);
  if (!config) return [];
  const activeVisitTypes = await readActiveVisitTypes(tx);
  const date = clinicDate(startsAt, config.timezone);
  const bounds = dayBounds(date, config.timezone);
  const [override] = await tx.select().from(dayOverrides)
    .where(and(eq(dayOverrides.doctorId, 1), eq(dayOverrides.date, date)));
  const occupied = await tx.select().from(reservations)
    .where(and(eq(reservations.doctorId, 1), lt(reservations.startsAt, bounds.end), gt(reservations.endsAt, bounds.start)));
  return generateSlotChoices(config, date, override ?? null, occupied, at, {
    durationMinutes,
    multiVisitTypeGrid: activeVisitTypes.length > 1,
  })
    .filter((slot) => slot.availability === "available")
    .map((slot) => slot.label);
}

export const whatsappBookingEvents: BookingEvents = {
  async created(tx, event) {
    await tx.insert(whatsappConsents).values({
      appointmentId: event.appointmentId,
      consented: event.whatsappConsent,
      recordedAt: event.at,
    });
    // Conversational bookings confirm directly in chat; never route them to Phase 1's fixed test recipient.
    if (event.whatsappConsent && event.channel !== "whatsapp") {
      await tx.insert(notifications).values({
        channel: "whatsapp",
        appointmentId: event.appointmentId,
        scheduledSendAt: event.at,
        updatedAt: event.at,
      });
    }
  },
};

export const reminderBookingEvents: BookingEvents = {
  async created(tx, event) {
    await enqueueRemindersForBooking(tx, {
      appointmentId: event.appointmentId,
      startsAt: new Date(event.receipt.startsAt),
      at: event.at,
      whatsappConsent: event.whatsappConsent,
      hasEmail: event.hasEmail,
    });
  },
};

export const reminderLifecycleEvents: BookingCancellationEvents = {
  async cancelled(tx, event) {
    await suppressPendingReminders(tx, event.appointmentId, event.at);
  },
  async statusUpdated(tx, event) {
    await suppressPendingReminders(tx, event.appointmentId, event.at);
  },
  async rescheduled(tx, event) {
    await rescheduleRemindersForAppointment(tx, {
      appointmentId: event.appointmentId,
      startsAt: event.startsAt,
      at: event.at,
      hasEmail: event.hasEmail,
    });
  },
};

export const whatsappCancellationEvents: BookingCancellationEvents = {
  async cancelled(tx, event) {
    const [appointment] = await tx
      .select({
        verified: appointments.whatsappNumberVerified,
        patientUserId: appointments.patientUserId,
        startsAt: appointments.startsAt,
        durationMinutes: appointments.durationMinutes,
      })
      .from(appointments)
      .where(and(
        eq(appointments.id, event.appointmentId),
        event.patientUserId ? eq(appointments.patientUserId, event.patientUserId) : undefined,
      ));
    const [consent] = await tx.select().from(whatsappConsents).where(and(
      eq(whatsappConsents.appointmentId, event.appointmentId),
      eq(whatsappConsents.consented, true),
      eq(whatsappConsents.withdrawn, false),
    ));
    if (!appointment?.verified || !appointment.patientUserId || !consent) return;
    const sameDaySlots = await computeSameDaySlots(tx, appointment.startsAt, appointment.durationMinutes, event.at);
    await tx.insert(notifications).values({
      channel: "whatsapp",
      appointmentId: event.appointmentId,
      event: "appointment_cancelled",
      scheduledSendAt: event.at,
      updatedAt: event.at,
      sameDaySlots,
    });
  },
};

export const emailBookingEvents: BookingEvents = {
  async created(tx, event) {
    if (event.hasEmail === false || !appointmentEmailQueueEnabled()) return;
    await tx.insert(notifications).values({
      channel: "email",
      appointmentId: event.appointmentId,
      event: "booking_created",
      scheduledSendAt: event.at,
      updatedAt: event.at,
    });
  },
};

export const emailCancellationEvents: BookingCancellationEvents = {
  async cancelled(tx, event) {
    // Patient self-cancellations do not queue a cancellation email; staff cancellations do.
    if (event.patientUserId || event.hasEmail === false || !appointmentEmailQueueEnabled()) return;
    const [appointment] = await tx
      .select({ startsAt: appointments.startsAt, durationMinutes: appointments.durationMinutes, cancelledByStaffId: appointments.cancelledByStaffId })
      .from(appointments)
      .where(eq(appointments.id, event.appointmentId));
    if (!appointment?.cancelledByStaffId) return;
    const sameDaySlots = await computeSameDaySlots(tx, appointment.startsAt, appointment.durationMinutes, event.at);
    await tx.insert(notifications).values({
      channel: "email",
      appointmentId: event.appointmentId,
      event: "appointment_cancelled",
      scheduledSendAt: event.at,
      updatedAt: event.at,
      sameDaySlots,
    });
  },
  async rescheduled(tx, event) {
    if (event.hasEmail === false || !appointmentEmailQueueEnabled()) return;
    await tx.insert(notifications).values({
      channel: "email",
      appointmentId: event.appointmentId,
      event: "appointment_rescheduled",
      status: "pending",
      attempts: 0,
      previousStartsAt: event.previousStartsAt,
      previousTimezone: event.previousTimezone,
      scheduledSendAt: event.at,
      updatedAt: event.at,
    }).onConflictDoUpdate({
      target: [notifications.appointmentId, notifications.event, notifications.channel],
      set: {
        status: "pending",
        attempts: 0,
        startedAt: null,
        sentAt: null,
        providerReference: null,
        errorCode: null,
        previousStartsAt: event.previousStartsAt,
        previousTimezone: event.previousTimezone,
        scheduledSendAt: event.at,
        updatedAt: event.at,
      },
    });
  },
};
