import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { ApplicationDatabase } from "@/db/connection";
import { appointments } from "@/db/schema/booking";
import type { ClinicPrincipal } from "@/modules/identity/access";
import { createSlotAvailabilityService } from "@/modules/scheduling/slots";

export function createClinicBookingAvailability(db: ApplicationDatabase, access: {
  requireClinicAccess(headers: Headers): Promise<ClinicPrincipal>;
}, clock = () => new Date()) {
  const slots = createSlotAvailabilityService(db, clock);
  return {
    async view(headers: Headers, date?: string, excludeAppointmentId?: string) {
      await access.requireClinicAccess(headers);
      let excludeReservationId: string | undefined;
      if (excludeAppointmentId !== undefined) {
        const appointmentId = z.uuid().parse(excludeAppointmentId);
        const [row] = await db.select({ reservationId: appointments.reservationId })
          .from(appointments)
          .where(and(eq(appointments.id, appointmentId), eq(appointments.doctorId, 1)));
        excludeReservationId = row?.reservationId ?? undefined;
      }
      return slots.read(date, excludeReservationId);
    },
  };
}
