import "server-only";
import { and, eq, gt, lt } from "drizzle-orm";
import type { BookingEvents, BookingCancellationEvents } from "@/modules/booking/events";
import { appointments } from "@/db/schema/booking";
import { emailNotifications } from "@/db/schema/notifications";
import { dayOverrides, reservations } from "@/db/schema/scheduling";
import { readClinicConfiguration } from "@/modules/clinic/repository";
import { clinicDate, dayBounds, generateSlotChoices } from "@/modules/scheduling/engine";
import { emailDeliveryEnabled } from "./email-provider";

export const emailBookingEvents: BookingEvents = {
  async created(tx, event) {
    if (!emailDeliveryEnabled()) return;
    await tx.insert(emailNotifications).values({ channel: "email", appointmentId: event.appointmentId, event: "booking_created", availableAt: event.at, updatedAt: event.at });
  },
};

export const emailCancellationEvents: BookingCancellationEvents = {
  async cancelled(tx, event) {
    // Patient cancellations do not need a cancellation notice. Staff cancellations do.
    if (event.patientUserId || !emailDeliveryEnabled()) return;
    const [appointment] = await tx.select({ startsAt: appointments.startsAt, cancelledByStaffId: appointments.cancelledByStaffId })
      .from(appointments).where(eq(appointments.id, event.appointmentId));
    if (!appointment?.cancelledByStaffId) return;
    const config = await readClinicConfiguration(tx);
    let sameDaySlots: string[] = [];
    if (config) {
      const date = clinicDate(appointment.startsAt, config.timezone), bounds = dayBounds(date, config.timezone);
      const [override] = await tx.select().from(dayOverrides).where(and(eq(dayOverrides.doctorId, 1), eq(dayOverrides.date, date)));
      const occupied = await tx.select().from(reservations).where(and(eq(reservations.doctorId, 1), lt(reservations.startsAt, bounds.end), gt(reservations.endsAt, bounds.start)));
      sameDaySlots = generateSlotChoices(config, date, override ?? null,
        occupied.filter((row) => row.startsAt < bounds.end && row.endsAt > bounds.start), event.at)
        .filter((slot) => slot.availability === "available").map((slot) => slot.label);
    }
    await tx.insert(emailNotifications).values({ channel: "email", appointmentId: event.appointmentId, event: "appointment_cancelled",
      availableAt: event.at, updatedAt: event.at, sameDaySlots });
  },
};
