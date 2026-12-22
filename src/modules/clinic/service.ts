import "server-only";
import { eq } from "drizzle-orm";
import type { ApplicationDatabase } from "@/db/connection";
import { clinicSettings, doctorProfile, visitTypes, weeklyHours } from "@/db/schema/clinic";
import type { ClinicPrincipal } from "@/modules/identity/access";
import { configurationSchema, toMinutes } from "./configuration";
import { readClinicConfiguration } from "./repository";
import { assertAppointmentsFit } from "@/modules/scheduling/constraints";

type AdminAccess = { requireAdminAccess(headers: Headers): Promise<ClinicPrincipal> };

export function createClinicService(db: ApplicationDatabase, access: AdminAccess, clock = () => new Date()) {
  async function get(headers: Headers) {
    await access.requireAdminAccess(headers);
    return readClinicConfiguration(db);
  }

  async function save(headers: Headers, input: unknown) {
    await access.requireAdminAccess(headers);
    const value = configurationSchema.parse(input);
    await db.transaction(async (tx) => {
      const now = clock();
      const clinic = { name: value.clinicName, email: value.email, phone: value.phone, timezone: value.timezone, updatedAt: now };
      await tx.insert(clinicSettings).values({ id: 1, ...clinic }).onConflictDoUpdate({ target: clinicSettings.id, set: clinic });
      const doctor = {
        name: value.doctorName, durationMinutes: value.durationMinutes, bufferBeforeMinutes: value.bufferBeforeMinutes,
        bufferAfterMinutes: value.bufferAfterMinutes, minLeadMinutes: value.minLeadMinutes, bookingHorizonDays: value.bookingHorizonDays,
      };
      // Upserting the singleton doctor row locks it until commit; schedule replacements cannot interleave.
      await tx.insert(doctorProfile).values({ id: 1, ...doctor }).onConflictDoUpdate({ target: doctorProfile.id, set: doctor });
      const existingTypes = await tx.select({ id: visitTypes.id, isDefault: visitTypes.isDefault })
        .from(visitTypes).where(eq(visitTypes.doctorId, 1));
      if (existingTypes.length === 0) {
        await tx.insert(visitTypes).values({
          doctorId: 1, name: "Consultation", description: "", feeLabel: "",
          durationMinutes: value.durationMinutes, sortOrder: 0, isActive: true, isDefault: true,
          createdAt: now, updatedAt: now,
        });
      } else if (existingTypes.length === 1) {
        await tx.update(visitTypes)
          .set({ durationMinutes: value.durationMinutes, updatedAt: now })
          .where(eq(visitTypes.id, existingTypes[0].id));
      } else {
        const defaultType = existingTypes.find((entry) => entry.isDefault);
        if (defaultType) {
          await tx.update(visitTypes)
            .set({ durationMinutes: value.durationMinutes, updatedAt: now })
            .where(eq(visitTypes.id, defaultType.id));
        }
      }
      await assertAppointmentsFit(tx, value, now);
      await tx.delete(weeklyHours).where(eq(weeklyHours.doctorId, 1));
      const intervals = value.weeklyHours.flatMap((day) => day.intervals.map((interval) => ({
        doctorId: 1, day: day.day, startMinute: toMinutes(interval.start), endMinute: toMinutes(interval.end),
      })));
      if (intervals.length) await tx.insert(weeklyHours).values(intervals);
    });
    return value;
  }

  return { get, save };
}
