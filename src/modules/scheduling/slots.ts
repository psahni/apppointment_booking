import "server-only";
import { and, eq, gt, gte, lt, lte, ne } from "drizzle-orm";
import { z } from "zod";
import type { ApplicationDatabase } from "@/db/connection";
import { dayOverrides, reservations } from "@/db/schema/scheduling";
import { readClinicConfiguration } from "@/modules/clinic/repository";
import { readActiveVisitTypes } from "@/modules/clinic/visit-types";
import type { VisitTypeSummary } from "@/modules/clinic/visit-types-model";
import { addDays, clinicDate, dayBounds, effectiveHours, generateSlotChoices, type SlotChoice } from "./engine";
import { dateSchema, SchedulingError } from "./models";

export type SlotReadOptions = {
  excludeReservationId?: string;
  visitTypeId?: string;
  durationMinutes?: number;
};

export type AvailableTimes = {
  configured: boolean; clinicName: string; doctorName: string; timezone: string;
  date: string; today: string; lastDate: string; closed: boolean; noAvailableDates: boolean;
  visitTypes: VisitTypeSummary[];
  selectedVisitTypeId: string | null;
  selectedDurationMinutes: number;
  slots: SlotChoice[];
};

// Shared read model for booking forms. Occupancy and internal notes never leave it.
export function createSlotAvailabilityService(db: ApplicationDatabase, clock = () => new Date()) {
  async function read(selected?: string, second?: string | SlotReadOptions): Promise<AvailableTimes> {
    const options: SlotReadOptions = typeof second === "string" ? { excludeReservationId: second } : (second ?? {});
    const requestedDate = selected === undefined ? undefined : dateSchema.parse(selected);
    const requestedVisitTypeId = options.visitTypeId === undefined
      ? undefined
      : (() => {
        const parsed = z.uuid().safeParse(options.visitTypeId);
        if (!parsed.success) throw new SchedulingError(400, "Choose a valid visit type.");
        return parsed.data;
      })();

    return db.transaction(async (tx) => {
      const now = clock(), config = await readClinicConfiguration(tx);
      const timezone = config?.timezone ?? "UTC", today = clinicDate(now, timezone);
      const date = requestedDate ?? today, lastDate = addDays(today, config?.bookingHorizonDays ?? 0);
      const activeVisitTypes = config ? await readActiveVisitTypes(tx) : [];
      const defaultType = activeVisitTypes.find((type) => type.isDefault) ?? activeVisitTypes[0] ?? null;

      const empty: AvailableTimes = {
        configured: !!config, clinicName: config?.clinicName ?? "", doctorName: config?.doctorName ?? "",
        timezone, date, today, lastDate, closed: false, noAvailableDates: false,
        visitTypes: activeVisitTypes,
        selectedVisitTypeId: defaultType?.id ?? null,
        selectedDurationMinutes: defaultType?.durationMinutes ?? config?.durationMinutes ?? 20,
        slots: [],
      };
      if (!config) return empty;
      if (date < today || date > lastDate) throw new SchedulingError(400, "Choose a date within the booking window.");

      let selectedVisitTypeId: string | null = defaultType?.id ?? null;
      let selectedDurationMinutes = defaultType?.durationMinutes ?? config.durationMinutes;
      if (options.durationMinutes !== undefined) {
        selectedDurationMinutes = options.durationMinutes;
        selectedVisitTypeId = requestedVisitTypeId && activeVisitTypes.some((type) => type.id === requestedVisitTypeId)
          ? requestedVisitTypeId
          : null;
      } else if (requestedVisitTypeId !== undefined) {
        const matched = activeVisitTypes.find((type) => type.id === requestedVisitTypeId);
        if (!matched) {
          throw new SchedulingError(404, "That visit type is no longer available. Choose an active visit type.");
        }
        selectedVisitTypeId = matched.id;
        selectedDurationMinutes = matched.durationMinutes;
      }

      const result: AvailableTimes = { ...empty, selectedVisitTypeId, selectedDurationMinutes };
      const slotOptions = { durationMinutes: selectedDurationMinutes, multiVisitTypeGrid: activeVisitTypes.length > 1 };

      const through = requestedDate ?? lastDate;
      const days: { date: string; start: Date; end: Date }[] = [];
      for (let candidate = date; candidate <= through; candidate = addDays(candidate, 1)) {
        try { days.push({ date: candidate, ...dayBounds(candidate, timezone) }); }
        catch (error) {
          // A timezone can skip a whole local date. Do not select that date
          // automatically; an explicit request still gets its validation error.
          if (requestedDate || !(error instanceof SchedulingError)) throw error;
        }
      }
      const first = days[0], last = days.at(-1)!;
      if (!first) return { ...result, noAvailableDates: true };
      // Read the bounded window in bulk, rather than querying once per closed day.
      const overrides = await tx.select().from(dayOverrides).where(and(eq(dayOverrides.doctorId, 1), gte(dayOverrides.date, first.date), lte(dayOverrides.date, last.date)));
      const occupied = await tx.select().from(reservations).where(and(
        eq(reservations.doctorId, 1),
        lt(reservations.startsAt, last.end),
        gt(reservations.endsAt, first.start),
        options.excludeReservationId ? ne(reservations.id, options.excludeReservationId) : undefined,
      ));
      const byDate = new Map(overrides.map((override) => [override.date, override]));
      let fallback = result;
      for (const day of days) {
        const override = byDate.get(day.date) ?? null;
        const dayOccupancy = occupied.filter((row) => row.startsAt < day.end && row.endsAt > day.start);
        const view: AvailableTimes = { ...result, date: day.date, closed: effectiveHours(config, day.date, override).length === 0,
          slots: generateSlotChoices(config, day.date, override, dayOccupancy, now, slotOptions) };
        if (day === first) fallback = view;
        if (requestedDate || view.slots.some((slot) => slot.availability === "available")) return view;
      }
      return { ...fallback, slots: [], noAvailableDates: true };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }
  return { read };
}
