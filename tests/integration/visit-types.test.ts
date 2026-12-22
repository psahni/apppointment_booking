import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { appointments, bookingAudit, bookingRequests } from "@/db/schema/booking";
import { doctorProfile, visitTypes } from "@/db/schema/clinic";
import { notifications } from "@/db/schema/notifications";
import { reservations } from "@/db/schema/scheduling";
import { createPatientBookingAccess } from "@/modules/booking/access";
import { createClinicBookingAvailability } from "@/modules/booking/clinic-booking";
import { createClinicAvailabilityHandler } from "@/modules/booking/clinic-booking-http";
import { createDoctorAppointmentsService } from "@/modules/booking/doctor-appointments";
import { createHostedBookingService } from "@/modules/booking/hosted";
import { createHostedAvailabilityHandler } from "@/modules/booking/hosted-http";
import { createPatientAppointmentsService } from "@/modules/booking/patient-appointments";
import { createBookingService } from "@/modules/booking/service";
import { createVisitTypesService } from "@/modules/clinic/visit-types";
import { createVisitTypesHandler } from "@/modules/clinic/visit-types-http";
import { createWhatsAppConversationService } from "@/modules/notifications/conversation-service";
import { createEmailDelivery } from "@/modules/notifications/delivery";
import { emailBookingEvents, emailCancellationEvents } from "@/modules/notifications/events";
import type { ConversationMessage } from "@/modules/notifications/meta-conversation";
import { createSlotAvailabilityService } from "@/modules/scheduling/slots";
import { baseURL, clinicInput, date, input, setupBookingIntegration } from "./booking-fixtures";

const ctx = setupBookingIntegration("visit_types_test");

function visitTypesRequest(method: string, headers: Headers, body?: object, origin = baseURL) {
  const copy = new Headers(headers);
  copy.set("origin", origin);
  copy.set("content-type", "application/json");
  return new Request(`${baseURL}/api/admin/visit-types`, {
    method,
    headers: copy,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

describe("multiple visit types and configurable durations", () => {
  it("seeds a default active visit type on clinic setup and enforces admin CRUD, ordering, default rules, and DB constraints", async () => {
    const visitTypesService = createVisitTypesService(ctx.database.db, ctx.identity.access, ctx.clock);
    const handler = createVisitTypesHandler(() => visitTypesService, () => baseURL);

    // Clinic settings seeded in beforeEach should automatically create one active default visit type.
    const initial = await visitTypesService.list(ctx.credentials.admin);
    expect(initial).toHaveLength(1);
    expect(initial[0]).toMatchObject({ name: "Consultation", durationMinutes: 20, isActive: true, isDefault: true, sortOrder: 0 });

    // Staff, patients, anonymous, and untrusted origins cannot read or mutate visit types.
    for (const [role, status] of [["anonymous", 401], ["staff", 403], ["patient", 401]] as const) {
      expect((await handler(visitTypesRequest("GET", ctx.credentials[role]))).status).toBe(status);
      expect((await handler(visitTypesRequest("PUT", ctx.credentials[role], { visitTypes: initial }))).status).toBe(status);
    }
    expect((await handler(visitTypesRequest("PUT", ctx.credentials.admin, { visitTypes: initial }, "https://evil.example.test"))).status).toBe(403);

    // Admin adds multiple visit types, reorders, sets a new default, and syncs doctor_profile.duration_minutes.
    const savedResponse = await handler(visitTypesRequest("PUT", ctx.credentials.admin, {
      visitTypes: [
        { id: initial[0].id, name: "New Consultation", description: "First evaluation", feeLabel: "₹500", durationMinutes: 30, sortOrder: 0, isActive: true, isDefault: true },
        { name: "Follow-up", description: "Quick check-in", feeLabel: "Free (within 7 days)", durationMinutes: 15, sortOrder: 1, isActive: true, isDefault: false },
        { name: "Minor Procedure", description: "In-clinic procedure", feeLabel: "₹1,500", durationMinutes: 45, sortOrder: 2, isActive: true, isDefault: false },
      ],
    }));
    expect(savedResponse.status).toBe(200);
    expect(savedResponse.headers.get("cache-control")).toBe("no-store");
    const { visitTypes: saved } = await savedResponse.json();
    expect(saved).toHaveLength(3);
    expect(saved.map((v: { name: string; durationMinutes: number }) => [v.name, v.durationMinutes])).toEqual([
      ["New Consultation", 30],
      ["Follow-up", 15],
      ["Minor Procedure", 45],
    ]);

    const [doctor] = await ctx.database.db.select().from(doctorProfile).where(eq(doctorProfile.id, 1));
    expect(doctor.durationMinutes).toBe(30);

    // Switching default and deactivating old default works atomically without tripping the unique default index.
    const switched = await visitTypesService.save(ctx.credentials.admin, {
      visitTypes: [
        { ...saved[1], isDefault: true },
        { ...saved[2], isDefault: false },
        { ...saved[0], isActive: false, isDefault: false },
      ],
    });
    expect(switched.map((v) => [v.name, v.isActive, v.isDefault, v.sortOrder])).toEqual([
      ["Follow-up", true, true, 0],
      ["Minor Procedure", true, false, 1],
      ["New Consultation", false, false, 2],
    ]);
    expect((await ctx.database.db.select().from(doctorProfile).where(eq(doctorProfile.id, 1)))[0].durationMinutes).toBe(15);

    // Rejects leaving zero active visit types or an inactive default.
    expect((await handler(visitTypesRequest("PUT", ctx.credentials.admin, {
      visitTypes: switched.map((v) => ({ ...v, isActive: false, isDefault: false })),
    }))).status).toBe(400);

    // PostgreSQL constraints hold even on direct writes.
    await expect(ctx.database.db.insert(visitTypes).values({
      doctorId: 1, name: "Second default", durationMinutes: 20, isActive: true, isDefault: true,
    })).rejects.toThrow();
    await expect(ctx.database.db.insert(visitTypes).values({
      doctorId: 1, name: "Inactive default", durationMinutes: 20, isActive: false, isDefault: true,
    })).rejects.toThrow();
    await expect(ctx.database.db.insert(visitTypes).values({
      doctorId: 1, name: "Too short", durationMinutes: 2, isActive: true, isDefault: false,
    })).rejects.toThrow();
  });

  it("calculates 15-minute grid mixed-duration slots and blocks concurrent overlapping mixed-duration bookings", async () => {
    const visitTypesService = createVisitTypesService(ctx.database.db, ctx.identity.access, ctx.clock);
    const [initial] = await visitTypesService.list(ctx.credentials.admin);
    const saved = await visitTypesService.save(ctx.credentials.admin, {
      visitTypes: [
        { id: initial.id, name: "New Consultation", durationMinutes: 30, isActive: true, isDefault: true, sortOrder: 0, description: "", feeLabel: "₹500" },
        { name: "Follow-up", durationMinutes: 15, isActive: true, isDefault: false, sortOrder: 1, description: "", feeLabel: "" },
        { name: "Procedure", durationMinutes: 45, isActive: true, isDefault: false, sortOrder: 2, description: "", feeLabel: "₹1,500" },
      ],
    });
    const [consult, followUp, procedure] = saved;

    const hosted = createHostedBookingService(ctx.database.db, { requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.clock);
    const hostedHandler = createHostedAvailabilityHandler(() => hosted);

    // Switching visit type dynamically recalculates slots on the 15-minute start grid.
    const followUpRes = await hostedHandler(new Request(`${baseURL}/api/patient/availability?date=${date}&visitTypeId=${followUp.id}`, { headers: ctx.credentials.patient }));
    expect(followUpRes.status).toBe(200);
    const followUpView = await followUpRes.json();
    expect(followUpView.availability.selectedVisitTypeId).toBe(followUp.id);
    expect(followUpView.availability.selectedDurationMinutes).toBe(15);
    expect(followUpView.availability.slots.slice(0, 3).map((s: { label: string }) => s.label)).toEqual([
      "9:00 AM – 9:15 AM", "9:15 AM – 9:30 AM", "9:30 AM – 9:45 AM",
    ]);

    const procRes = await hostedHandler(new Request(`${baseURL}/api/patient/availability?date=${date}&visitTypeId=${procedure.id}`, { headers: ctx.credentials.patient }));
    expect(procRes.status).toBe(200);
    const procView = await procRes.json();
    expect(procView.availability.selectedDurationMinutes).toBe(45);
    expect(procView.availability.slots[0].label).toBe("9:00 AM – 9:45 AM");
    expect(procView.availability.slots.at(-1).label).toBe("11:15 AM – 12:00 PM");

    // Unknown or inactive visitTypeId is rejected on availability and booking.
    expect((await hostedHandler(new Request(`${baseURL}/api/patient/availability?date=${date}&visitTypeId=${randomUUID()}`, { headers: ctx.credentials.patient }))).status).toBe(404);
    await expect(ctx.service.bookPatient(ctx.credentials.patient, {
      ...input(`${date}T09:00:00Z`), visitTypeId: randomUUID(),
    })).rejects.toMatchObject({ statusCode: 409, code: "VISIT_TYPE_UNAVAILABLE" });

    // Concurrent overlapping mixed-duration bookings: 45m procedure at 09:00 vs 15m follow-up at 09:30 -> only one succeeds!
    const results = await Promise.allSettled([
      ctx.service.bookPatient(ctx.credentials.patient, { ...input(`${date}T09:00:00Z`), visitTypeId: procedure.id }),
      ctx.service.bookPatient(ctx.credentials.other, { ...input(`${date}T09:30:00Z`), visitTypeId: followUp.id }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // Also verify PostgreSQL GiST reservation_no_overlap rejects direct overlapping inserts for mixed durations.
    const [existingReservation] = await ctx.database.db.select().from(reservations);
    await expect(ctx.database.db.insert(reservations).values({
      doctorId: 1,
      kind: "appointment",
      startsAt: new Date(existingReservation.startsAt.getTime() + 5 * 60_000),
      endsAt: new Date(existingReservation.startsAt.getTime() + 20 * 60_000),
    })).rejects.toThrow();

    // Verify 3 x 45-min visits cannot double-book inside a 2-hour window (09:00–11:00 -> at most 2 fit!).
    await ctx.database.db.delete(bookingRequests);
    await ctx.database.db.delete(bookingAudit);
    await ctx.database.db.delete(appointments);
    await ctx.database.db.delete(reservations);
    const r1 = await ctx.service.bookForClinic(ctx.credentials.staff, { ...clinicInput(`${date}T09:00:00Z`), visitTypeId: procedure.id });
    const r2 = await ctx.service.bookForClinic(ctx.credentials.staff, { ...clinicInput(`${date}T09:45:00Z`), visitTypeId: procedure.id });
    expect(r1.durationMinutes).toBe(45);
    expect(r2.durationMinutes).toBe(45);
    // 10:15–11:00 overlaps 09:45–10:30 -> rejected.
    await expect(ctx.service.bookForClinic(ctx.credentials.staff, { ...clinicInput(`${date}T10:15:00Z`), visitTypeId: procedure.id }))
      .rejects.toMatchObject({ statusCode: 409, code: "SLOT_UNAVAILABLE" });
    // 10:30–11:15 fits cleanly right after 09:45–10:30, and consult (30m) fits at 11:15–11:45!
    const r3 = await ctx.service.bookForClinic(ctx.credentials.staff, { ...clinicInput(`${date}T10:30:00Z`), visitTypeId: procedure.id });
    const r4 = await ctx.service.bookForClinic(ctx.credentials.staff, { ...clinicInput(`${date}T11:15:00Z`), visitTypeId: consult.id });
    expect(r3.endsAt).toBe(`${date}T11:15:00.000Z`);
    expect(r4.endsAt).toBe(`${date}T11:45:00.000Z`);
  });

  it("preserves historical appointment snapshots after edits/deactivation and uses booked duration for reschedule, cancellation slots, calendar, and emails", async () => {
    const visitTypesService = createVisitTypesService(ctx.database.db, ctx.identity.access, ctx.clock);
    const [initial] = await visitTypesService.list(ctx.credentials.admin);
    const [consult, followUp, procedure] = await visitTypesService.save(ctx.credentials.admin, {
      visitTypes: [
        { id: initial.id, name: "New Consultation", durationMinutes: 30, isActive: true, isDefault: true, sortOrder: 0, description: "", feeLabel: "₹500" },
        { name: "Follow-up", durationMinutes: 15, isActive: true, isDefault: false, sortOrder: 1, description: "", feeLabel: "" },
        { name: "Minor Procedure", durationMinutes: 45, isActive: true, isDefault: false, sortOrder: 2, description: "", feeLabel: "₹1,500" },
      ],
    });

    const previousEmailFlag = process.env.EMAIL_DELIEVERY_ON;
    process.env.EMAIL_DELIEVERY_ON = "true";
    try {
      const bookingWithEmails = createBookingService(
        ctx.database.db,
        { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) },
        ctx.protection,
        ctx.clock,
        emailBookingEvents,
      );
      const doctor = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => ctx.protection, ctx.clock, emailCancellationEvents);
      const patientAppointments = createPatientAppointmentsService(ctx.database.db, { requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.clock);
      const clinicAvailability = createClinicBookingAvailability(ctx.database.db, ctx.identity.access, ctx.clock);
      const clinicAvailabilityHandler = createClinicAvailabilityHandler(() => clinicAvailability);

      // Book a 45-min Minor Procedure for the patient at 09:00–09:45.
      const booked = await bookingWithEmails.bookPatient(ctx.credentials.patient, {
        ...input(`${date}T09:00:00Z`),
        visitTypeId: procedure.id,
      });
      expect(booked).toMatchObject({ durationMinutes: 45, visitTypeId: procedure.id, visitTypeName: "Minor Procedure", endsAt: `${date}T09:45:00.000Z` });

      // Admin now renames Minor Procedure -> "Surgical Consult", resizes to 60 min, and deactivates it.
      await visitTypesService.save(ctx.credentials.admin, {
        visitTypes: [
          { ...consult, isDefault: true },
          { ...followUp, isDefault: false },
          { ...procedure, name: "Surgical Consult", durationMinutes: 60, isActive: false, isDefault: false },
        ],
      });

      // Historical snapshot remains untouched on patient appointments, doctor agenda, and doctor calendar!
      const [patientRow] = await patientAppointments.list(ctx.credentials.patient);
      expect(patientRow).toMatchObject({ visitTypeName: "Minor Procedure", durationMinutes: 45 });

      const agenda = await doctor.view(ctx.credentials.admin, date);
      expect(agenda.appointments[0]).toMatchObject({ visitTypeName: "Minor Procedure", durationMinutes: 45 });

      const cal = await ctx.schedule.calendar(ctx.credentials.admin, date, "day");
      const calAppointment = cal.days[0].events.find((e) => e.kind === "appointment");
      expect(calAppointment).toMatchObject({ visitTypeName: "Minor Procedure", durationMinutes: 45 });

      // Reschedule availability for this appointment uses its booked 45-min duration (even though the visit type was resized to 60m & deactivated).
      const rescheduleAvailRes = await clinicAvailabilityHandler(
        new Request(`${baseURL}/api/admin/booking-availability?date=${date}&excludeAppointmentId=${booked.id}`, { headers: ctx.credentials.staff }),
      );
      expect(rescheduleAvailRes.status).toBe(200);
      const rescheduleAvail = await rescheduleAvailRes.json();
      expect(rescheduleAvail.selectedDurationMinutes).toBe(45);
      expect(rescheduleAvail.slots[0].label).toBe("9:00 AM – 9:45 AM");

      // Block 09:45–11:30 so only 09:00–09:45 (its own slot) and 11:30–12:00 (only 30 min!) are left free.
      await ctx.schedule.addBreak(ctx.credentials.admin, { date, start: "09:45", end: "11:30", reason: "Break" });
      // Attempting to reschedule the 45-min visit into the 30-min gap at 11:30 fails.
      await expect(doctor.reschedule(ctx.credentials.staff, { appointmentId: booked.id, startsAt: `${date}T11:30:00Z` }))
        .rejects.toMatchObject({ statusCode: 409, code: "SLOT_UNAVAILABLE" });

      // Remove break and add a shorter break 10:15–11:15 so 11:15–12:00 (45 min) is available for reschedule.
      const breaks = (await ctx.schedule.preview(ctx.credentials.admin, date)).blocks;
      await ctx.schedule.removeBreak(ctx.credentials.admin, { date, id: breaks[0].id });
      await ctx.schedule.addBreak(ctx.credentials.admin, { date, start: "10:15", end: "11:15", reason: "Short break" });

      const rescheduled = await doctor.reschedule(ctx.credentials.staff, { appointmentId: booked.id, startsAt: `${date}T11:15:00Z` });
      expect(rescheduled).toMatchObject({ startsAt: `${date}T11:15:00.000Z`, endsAt: `${date}T12:00:00.000Z` });
      const [afterReschedule] = await ctx.database.db.select().from(appointments).where(eq(appointments.id, booked.id));
      expect(afterReschedule).toMatchObject({ durationMinutes: 45, visitTypeName: "Minor Procedure" });

      // Now block 09:30–10:15 (leaving only 09:00–09:30 = 30 min before the break) and cancel the 45-min appointment with blockOriginalTime = true.
      // Same-day cancellation slots should be empty because NO 45-minute window remains (even though 30-min and 15-min slots would fit in 09:00–09:30!).
      await ctx.schedule.addBreak(ctx.credentials.admin, { date, start: "09:30", end: "10:15", reason: "Second break" });
      await doctor.cancel(ctx.credentials.admin, {
        appointmentId: booked.id,
        reason: "Equipment maintenance",
        rebookingInstruction: "Please pick another day.",
        blockOriginalTime: true,
      });
      const [cancelNotice] = await ctx.database.db.select().from(notifications)
        .where(eq(notifications.event, "appointment_cancelled"));
      expect(cancelNotice.sameDaySlots).toEqual([]);

      // Verify delivered emails include the snapshotted visit type name.
      const sent: { subject: string; text: string }[] = [];
      const delivery = createEmailDelivery(ctx.database.db, {
        async send(message) {
          sent.push({ subject: message.subject, text: message.text });
          return { status: "accepted", providerMessageId: `msg_${sent.length}` };
        },
      }, ctx.protection, baseURL, process.env, ctx.clock);
      await delivery.sendForAppointmentEvent(booked.id, "appointment_cancelled");
      expect(sent).toHaveLength(1);
      expect(sent[0].text).toContain("Visit type: Minor Procedure.");
    } finally {
      if (previousEmailFlag === undefined) delete process.env.EMAIL_DELIEVERY_ON;
      else process.env.EMAIL_DELIEVERY_ON = previousEmailFlag;
    }
  });

  it("presents active visit types in WhatsApp chat when >1 active type exists and books with the chosen duration", async () => {
    const visitTypesService = createVisitTypesService(ctx.database.db, ctx.identity.access, ctx.clock);
    const [initial] = await visitTypesService.list(ctx.credentials.admin);
    const [consult, procedure] = await visitTypesService.save(ctx.credentials.admin, {
      visitTypes: [
        { id: initial.id, name: "New Consultation", durationMinutes: 30, isActive: true, isDefault: true, sortOrder: 0, description: "", feeLabel: "₹500" },
        { name: "Minor Procedure", durationMinutes: 45, isActive: true, isDefault: false, sortOrder: 1, description: "", feeLabel: "₹1,500" },
      ],
    });

    const sent: ConversationMessage[] = [];
    const send = vi.fn(async (_to: string, message: ConversationMessage) => { sent.push(message); });
    const flow = createWhatsAppConversationService(
      ctx.database.db,
      ctx.service,
      createSlotAvailabilityService(ctx.database.db, ctx.clock),
      ctx.identity.patient,
      { send },
      ctx.protectionKey,
      ctx.clock,
    );

    const phone = "+919876543210";
    await flow.process(phone, "wa-1", "hi");
    await flow.process(phone, "wa-2", "book");
    await flow.process(phone, "wa-3", "Asha Rao");
    await flow.process(phone, "wa-4", "asha.vt@example.test");
    const afterCode = await flow.process(phone, "wa-5", "0000");

    // With 2 active visit types, chat enters SELECTING_VISIT_TYPE and sends an interactive list.
    expect(afterCode?.state).toBe("SELECTING_VISIT_TYPE");
    expect(afterCode?.reply).toMatchObject({
      type: "list",
      rows: [
        { id: `VT:${consult.id}`, title: "New Consultation", description: "30 min · ₹500" },
        { id: `VT:${procedure.id}`, title: "Minor Procedure", description: "45 min · ₹1,500" },
      ],
    });

    // Patient chooses Minor Procedure (45 min).
    const afterVisitType = await flow.process(phone, "wa-6", `VT:${procedure.id}`);
    expect(afterVisitType?.state).toBe("SELECTING_DATE");

    const afterDate = await flow.process(phone, "wa-7", `D:${date}`);
    expect(afterDate?.state).toBe("SELECTING_SLOT");
    expect(afterDate?.reply).toMatchObject({
      type: "list",
      rows: expect.arrayContaining([
        expect.objectContaining({ id: `S:${date}T09:00:00.000Z`, title: "9:00 AM – 9:45 AM" }),
      ]),
    });

    const summary = await flow.process(phone, "wa-8", `S:${date}T09:00:00.000Z`);
    expect(summary?.state).toBe("CONFIRMING_BOOKING");
    expect(summary?.reply.body).toContain("Visit type: Minor Procedure (45 min)");

    const confirmed = await flow.process(phone, "wa-9", "confirm_updates");
    expect(confirmed?.state).toBe("BOOKING_COMPLETED");
    expect(confirmed?.reply.body).toContain("Visit type: Minor Procedure (45 min).");

    const [savedAppointment] = await ctx.database.db.select().from(appointments);
    expect(savedAppointment).toMatchObject({
      visitTypeId: procedure.id,
      visitTypeName: "Minor Procedure",
      durationMinutes: 45,
      startsAt: new Date(`${date}T09:00:00.000Z`),
      endsAt: new Date(`${date}T09:45:00.000Z`),
    });
  });
});
