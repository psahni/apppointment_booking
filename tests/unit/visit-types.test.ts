import { describe, expect, it } from "vitest";
import { emptyConfiguration, type ClinicConfiguration } from "@/modules/clinic/configuration";
import { formatVisitTypeMeta, saveVisitTypesSchema } from "@/modules/clinic/visit-types-model";
import { generateSlotChoices, generateSlots, slotStepMinutes } from "@/modules/scheduling/engine";
import type { Occupancy } from "@/modules/scheduling/models";

const date = "2026-11-09"; // Monday
const now = new Date("2026-11-09T07:00:00Z");

function config(overrides: Partial<ClinicConfiguration> = {}): ClinicConfiguration {
  const value = { ...emptyConfiguration(), clinicName: "Clinic", doctorName: "Doctor", timezone: "UTC", minLeadMinutes: 0, ...overrides };
  value.weeklyHours[0].intervals = [{ start: "09:00", end: "12:00" }];
  return value;
}

function occupancy(start: string, end: string, kind: "block" | "appointment" = "appointment"): Occupancy {
  return { kind, startsAt: new Date(start), endsAt: new Date(end) };
}

describe("visit types schema and formatting", () => {
  it("validates multiple visit types with optional description and plain-text fee label", () => {
    const parsed = saveVisitTypesSchema.parse({
      visitTypes: [
        { name: " New Consultation ", description: " First visit ", feeLabel: " ₹500 ", durationMinutes: 30, sortOrder: 0, isActive: true, isDefault: true },
        { name: "Follow-up", feeLabel: "Free (within 7 days)", durationMinutes: 15, sortOrder: 1, isActive: true, isDefault: false },
        { name: "Legacy Visit", durationMinutes: 45, sortOrder: 2, isActive: false, isDefault: false },
      ],
    });
    expect(parsed.visitTypes[0]).toMatchObject({ name: "New Consultation", description: "First visit", feeLabel: "₹500", durationMinutes: 30 });
    expect(parsed.visitTypes[1]).toMatchObject({ name: "Follow-up", description: "", feeLabel: "Free (within 7 days)" });
  });

  it("enforces at least one active visit type and exactly one active default", () => {
    expect(saveVisitTypesSchema.safeParse({ visitTypes: [] }).success).toBe(false);
    expect(saveVisitTypesSchema.safeParse({
      visitTypes: [{ name: "Inactive only", durationMinutes: 20, isActive: false, isDefault: false }],
    }).success).toBe(false);
    expect(saveVisitTypesSchema.safeParse({
      visitTypes: [
        { name: "Active", durationMinutes: 20, isActive: true, isDefault: false },
        { name: "Inactive default", durationMinutes: 30, isActive: false, isDefault: true },
      ],
    }).success).toBe(false);
    expect(saveVisitTypesSchema.safeParse({
      visitTypes: [
        { name: "One", durationMinutes: 20, isActive: true, isDefault: true },
        { name: "Two", durationMinutes: 30, isActive: true, isDefault: true },
      ],
    }).success).toBe(false);
  });

  it("rejects duplicate active names, duplicate IDs, control chars, and invalid durations", () => {
    expect(saveVisitTypesSchema.safeParse({
      visitTypes: [
        { name: "Consultation", durationMinutes: 20, isActive: true, isDefault: true },
        { name: " consultation ", durationMinutes: 30, isActive: true, isDefault: false },
      ],
    }).success).toBe(false);

    // Inactive visit type with the same name as an active one is allowed (for history).
    expect(saveVisitTypesSchema.safeParse({
      visitTypes: [
        { name: "Consultation", durationMinutes: 20, isActive: true, isDefault: true },
        { name: "Consultation", durationMinutes: 30, isActive: false, isDefault: false },
      ],
    }).success).toBe(true);

    const sameId = "11111111-1111-4111-8111-111111111111";
    expect(saveVisitTypesSchema.safeParse({
      visitTypes: [
        { id: sameId, name: "A", durationMinutes: 20, isActive: true, isDefault: true },
        { id: sameId, name: "B", durationMinutes: 30, isActive: true, isDefault: false },
      ],
    }).success).toBe(false);

    expect(saveVisitTypesSchema.safeParse({
      visitTypes: [{ name: "Bad\u0007Name", durationMinutes: 20, isActive: true, isDefault: true }],
    }).success).toBe(false);

    for (const durationMinutes of [4, 241, 15.5]) {
      expect(saveVisitTypesSchema.safeParse({
        visitTypes: [{ name: "Visit", durationMinutes, isActive: true, isDefault: true }],
      }).success).toBe(false);
    }
  });

  it("formats visit type duration and optional fee label", () => {
    expect(formatVisitTypeMeta({ durationMinutes: 30, feeLabel: "₹500" })).toBe("30 min · ₹500");
    expect(formatVisitTypeMeta({ durationMinutes: 15, feeLabel: "  " })).toBe("15 min");
    expect(formatVisitTypeMeta({ durationMinutes: 45 })).toBe("45 min");
  });
});

describe("mixed-duration slot stepping rules", () => {
  it("preserves legacy stepping when only one active visit type exists", () => {
    const clinic = config({ durationMinutes: 20, bufferBeforeMinutes: 5, bufferAfterMinutes: 10 });
    expect(slotStepMinutes(clinic, { durationMinutes: 20, multiVisitTypeGrid: false })).toBe(35);
    const single = generateSlots(clinic, date, null, [], now, { durationMinutes: 20, multiVisitTypeGrid: false });
    const legacy = generateSlots(clinic, date, null, [], now);
    expect(single).toEqual(legacy);
  });

  it("uses a 15-minute start grid for multi-type clinics and falls back to duration when shorter than 15m", () => {
    const clinic = config({ durationMinutes: 30 });
    expect(slotStepMinutes(clinic, { durationMinutes: 45, multiVisitTypeGrid: true })).toBe(15);
    expect(slotStepMinutes(clinic, { durationMinutes: 15, multiVisitTypeGrid: true })).toBe(15);
    expect(slotStepMinutes(clinic, { durationMinutes: 10, multiVisitTypeGrid: true })).toBe(10);

    const shortSlots = generateSlots(clinic, date, null, [], now, { durationMinutes: 10, multiVisitTypeGrid: true });
    expect(shortSlots.slice(0, 4).map((slot) => slot.label)).toEqual([
      "9:00 AM – 9:10 AM",
      "9:10 AM – 9:20 AM",
      "9:20 AM – 9:30 AM",
      "9:30 AM – 9:40 AM",
    ]);
  });

  it("fits a 45-minute procedure cleanly inside a free 11:00–12:00 window after mixed earlier bookings", () => {
    const clinic = config({ durationMinutes: 30 });
    const occupied = [
      occupancy(`${date}T09:00:00Z`, `${date}T09:30:00Z`, "appointment"), // 30m consult
      occupancy(`${date}T09:30:00Z`, `${date}T09:45:00Z`, "appointment"), // 15m follow-up
      occupancy(`${date}T10:15:00Z`, `${date}T11:00:00Z`, "block"),       // 45m personal break
    ];

    const procedureSlots = generateSlots(clinic, date, null, occupied, now, { durationMinutes: 45, multiVisitTypeGrid: true });
    // 09:45–10:15 is only 30m so 45m does NOT fit there; 11:00–11:45 and 11:15–12:00 DO fit!
    expect(procedureSlots.map((slot) => slot.label)).toEqual([
      "11:00 AM – 11:45 AM",
      "11:15 AM – 12:00 PM",
    ]);

    const followUpChoices = generateSlotChoices(clinic, date, null, occupied, now, { durationMinutes: 15, multiVisitTypeGrid: true });
    expect(followUpChoices.filter((slot) => slot.availability === "available").map((slot) => slot.label)).toEqual([
      "9:45 AM – 10:00 AM",
      "10:00 AM – 10:15 AM",
      "11:00 AM – 11:15 AM",
      "11:15 AM – 11:30 AM",
      "11:30 AM – 11:45 AM",
      "11:45 AM – 12:00 PM",
    ]);
    // Appointments appear as unavailable; personal breaks stay hidden in patient-safe choices.
    expect(followUpChoices.filter((slot) => slot.availability === "unavailable").map((slot) => slot.label)).toEqual([
      "9:00 AM – 9:15 AM",
      "9:15 AM – 9:30 AM",
      "9:30 AM – 9:45 AM",
    ]);
  });

  it("respects shared clinic buffers on mixed-duration candidates", () => {
    const clinic = config({ durationMinutes: 30, bufferBeforeMinutes: 5, bufferAfterMinutes: 5 });
    // Existing 15m appointment 09:05–09:20 reserves 09:00–09:25 with buffers.
    const occupied = [occupancy(`${date}T09:00:00Z`, `${date}T09:25:00Z`, "appointment")];
    const thirtyMin = generateSlots(clinic, date, null, occupied, now, { durationMinutes: 30, multiVisitTypeGrid: true });
    // Candidates start at 09:05, 09:20, 09:35... 09:20 needs 09:15–09:55 (overlaps 09:00–09:25); 09:35 needs 09:30–10:10 (fits!).
    expect(thirtyMin[0]).toMatchObject({
      label: "9:35 AM – 10:05 AM",
      occupiedStart: `${date}T09:30:00.000Z`,
      occupiedEnd: `${date}T10:10:00.000Z`,
    });
  });
});
