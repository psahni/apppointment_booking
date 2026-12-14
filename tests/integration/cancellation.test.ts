import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { describe, expect, it } from "vitest";
import { patientSession, patientUser, staffAccess, staffSession, staffUser } from "@/db/schema/auth";
import { appointments, bookingAudit, bookingRequests } from "@/db/schema/booking";
import { clinicSettings } from "@/db/schema/clinic";
import { reservations } from "@/db/schema/scheduling";
import { createDoctorAppointmentsService } from "@/modules/booking/doctor-appointments";
import { createDoctorAppointmentsHandler } from "@/modules/booking/doctor-http";
import { createPatientAppointmentsService } from "@/modules/booking/patient-appointments";
import { createPatientCancellationService } from "@/modules/booking/patient-cancellation";
import { adminEmail, baseURL, clinicInput, configuration, date, doctorInput, input, setupBookingIntegration } from "./booking-fixtures";

const ctx = setupBookingIntegration("cancellation_test");

describe("patient cancellation cooldown", () => {
  it("waits exactly three hours after two cancellations, then starts a new two-cancellation cycle", async () => {
    const firstInput = input(), first = await ctx.service.bookPatient(ctx.credentials.patient, firstInput);
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: first.id });
    ctx.now = new Date(ctx.now.getTime() + 60_000);
    const second = await ctx.service.bookPatient(ctx.credentials.patient, input());
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: second.id });
    const secondCancelledAt = ctx.now.getTime();
    // Old cancellations had no dedicated metadata; their audit records remain usable.
    await ctx.database.db.update(appointments).set({ patientCancelledAt: null, patientCancellationLate: null }).where(eq(appointments.id, first.id));
    const rejected = await Promise.allSettled([ctx.service.bookPatient(ctx.credentials.patient, input()), ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:20:00Z`))]);
    expect(rejected).toHaveLength(2);
    for (const result of rejected) expect(result).toMatchObject({ status: "rejected", reason: { code: "PATIENT_CANCELLATION_COOLDOWN" } });
    expect(await ctx.service.bookPatient(ctx.credentials.patient, firstInput)).toEqual(first);
    await ctx.service.bookPatient(ctx.credentials.other, input(`${date}T09:20:00Z`));
    await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:40:00Z`));
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-11T09:00:00Z"))).rejects.toMatchObject({ code: "PATIENT_CANCELLATION_COOLDOWN" });
    ctx.now = new Date(secondCancelledAt + 3 * 60 * 60 * 1000 - 1);
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input())).rejects.toMatchObject({ code: "PATIENT_CANCELLATION_COOLDOWN" });
    ctx.now = new Date(secondCancelledAt + 3 * 60 * 60 * 1000);
    await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-11T09:00:00Z"));
    const third = await ctx.service.bookPatient(ctx.credentials.patient, input());
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: third.id });
    const fourth = await ctx.service.bookPatient(ctx.credentials.patient, input());
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: fourth.id });
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input())).rejects.toMatchObject({ code: "PATIENT_CANCELLATION_COOLDOWN" });
    expect(await ctx.counts()).toEqual([7, 3, 11, 7]);
  });
  it("counts cancellations on different dates toward the same patient cooldown", async () => {
    const first = await ctx.service.bookPatient(ctx.credentials.patient, input());
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: first.id });
    const second = await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-11T09:00:00Z"));
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: second.id });
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-12T09:00:00Z"))).rejects.toMatchObject({ code: "PATIENT_CANCELLATION_COOLDOWN" });
    expect(await ctx.counts()).toEqual([2, 0, 4, 2]);
  });
  it("extends the wait for older cancellation history that violated the new rule", async () => {
    const start = ctx.now.getTime(), ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const first = await ctx.service.bookPatient(ctx.credentials.patient, input());
      await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: first.id }); ids.push(first.id);
      // Create legacy history through the staff-exempt path, then link the patient
      // directly in the synthetic test to model data saved before enforcement.
      if (i === 1) break;
      ctx.now = new Date(ctx.now.getTime() + 60_000);
    }
    const legacy = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput());
    await ctx.doctorService().cancel(ctx.credentials.admin, doctorInput(legacy.id));
    await ctx.database.db.update(bookingAudit).set({ actorKind: "patient", actorId: ctx.patientId, createdAt: new Date(start + 2 * 60_000) }).where(and(eq(bookingAudit.appointmentId, legacy.id), eq(bookingAudit.action, "cancelled")));
    await ctx.database.db.update(appointments).set({ source: "patient", patientUserId: ctx.patientId, createdByStaffId: null, cancelledByStaffId: null, cancelledAt: null, cancellationReason: null, rebookingInstruction: null, originalTimeBlocked: false }).where(eq(appointments.id, legacy.id));
    ctx.now = new Date(start + 2 * 60_000 + 3 * 60 * 60 * 1000 - 1);
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input())).rejects.toMatchObject({ code: "PATIENT_CANCELLATION_COOLDOWN" });
    ctx.now = new Date(ctx.now.getTime() + 1);
    expect((await ctx.service.bookPatient(ctx.credentials.patient, input())).status).toBe("confirmed");
  });
});

describe("doctor appointment list and basic cancellation", () => {
  it("lists minimal decrypted contacts and all statuses by clinic date, retaining cancelled history", async () => {
    const first = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const second = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:20:00Z`));
    await ctx.doctorService().cancel(ctx.credentials.admin, doctorInput(first.id));
    const response = await ctx.doctorHandler()(ctx.httpRequest(`appointments?date=${date}`, "admin"));
    expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("private, no-store"); expect(response.headers.get("Vary")).toBe("Cookie");
    const data = await response.json();
    expect(data).toMatchObject({ configured: true, date, timezone: "UTC" });
    expect(data.appointments.map((a: { id: string }) => a.id)).toEqual([first.id, second.id]);
    expect(data.appointments[0]).toMatchObject({ status: "cancelled", canCancel: false, contact: { name: "Synthetic Patient", email: adminEmail, phone: "+919876543210" }, cancellation: { reason: "Doctor unavailable", originalTimeBlocked: false } });
    expect(data.appointments[1]).toMatchObject({ status: "confirmed", canCancel: true, cancellation: null });
    for (const value of ["contactCiphertext", "patientUserId", "cancelledByStaffId", "sessionId", "reservationId", "actorId"]) expect(JSON.stringify(data)).not.toContain(value);
    await ctx.database.db.update(appointments).set({ status: "no_show" }).where(eq(appointments.id, second.id));
    expect((await ctx.doctorService().view(ctx.credentials.admin, date)).appointments[1]).toMatchObject({ status: "no_show", canCancel: false });
    await ctx.database.db.update(appointments).set({ status: "completed" }).where(eq(appointments.id, second.id));
    expect((await ctx.doctorService().view(ctx.credentials.admin, date)).appointments[1]).toMatchObject({ status: "completed", canCancel: false });
    const patientList = await createPatientAppointmentsService(ctx.database.db, ctx.identity.patientAccess, ctx.clock).view(ctx.credentials.patient);
    expect(patientList.history[0].status).toBe("cancelled");
    expect(JSON.stringify(patientList)).not.toContain("Doctor unavailable");
  });
  it("selects the clinic-local start date with half-open midnight bounds", async () => {
    const config = { ...configuration(), timezone: "Asia/Kolkata" };
    config.weeklyHours.forEach((d) => { d.intervals = [{ start: "00:00", end: "02:00" }, { start: "23:00", end: "23:59" }]; });
    await ctx.clinic.save(ctx.credentials.admin, config);
    await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-09T17:30:00Z"));
    const midnight = await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-09T18:30:00Z"));
    await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-10T18:30:00Z"));
    expect((await ctx.doctorService().view(ctx.credentials.admin, date)).appointments.map((a) => a.id)).toEqual([midnight.id]);
    ctx.now = new Date("2026-11-09T19:00:00Z");
    expect((await ctx.doctorService().view(ctx.credentials.admin)).date).toBe(date);
  });
  it.each(["2026-03-08", "2026-11-01"])("lists bookings on the DST transition date %s", async (day) => {
    ctx.now = new Date(new Date(`${day}T00:00Z`).getTime() - 86_400_000);
    const config = { ...configuration(), timezone: "America/New_York" };
    config.weeklyHours.forEach((d) => { d.intervals = [{ start: "00:00", end: "05:00" }]; });
    await ctx.clinic.save(ctx.credentials.admin, config);
    const slots = (await ctx.schedule.preview(ctx.credentials.admin, day)).slots;
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input(slots.at(-1)!.startsAt));
    expect((await ctx.doctorService().view(ctx.credentials.admin, day)).appointments.map((a) => a.id)).toEqual([booked.id]);
  });
  it("handles empty/unconfigured lists without needing a contact key and validates dates", async () => {
    const noKey = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => { throw new Error("missing secret key"); }, ctx.clock);
    expect((await noKey.view(ctx.credentials.admin, date)).appointments).toEqual([]);
    for (const day of ["2026-02-30", "bad", "", "2026-11-10T09:00:00Z"]) expect((await ctx.doctorHandler()(ctx.httpRequest(`appointments?date=${day}`, "admin"))).status).toBe(400);
    await ctx.database.db.delete(clinicSettings);
    expect(await noKey.view(ctx.credentials.admin)).toEqual({ configured: false, date: "", timezone: "", appointments: [] });
  });
  it.each([false, true])("cancels atomically with original-time block=%s, preserving contacts, snapshots and receipts", async (block) => {
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), bufferBeforeMinutes: 5, bufferAfterMinutes: 10 });
    const slot = (await ctx.schedule.preview(ctx.credentials.admin, date)).slots[0];
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input(slot.startsAt));
    const [before] = await ctx.database.db.select().from(appointments), [occupied] = await ctx.database.db.select().from(reservations);
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), durationMinutes: 30 });
    const response = await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", doctorInput(booked.id, block)));
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ appointment: { id: booked.id, status: "cancelled" } });
    const [after] = await ctx.database.db.select().from(appointments);
    expect(after).toEqual({ ...before, status: "cancelled", reservationId: null, cancelledAt: ctx.now, cancelledByStaffId: ctx.adminId,
      cancellationReason: "Doctor unavailable", rebookingInstruction: "Please book another available time.", originalTimeBlocked: block });
    expect(await ctx.counts()).toEqual([1, block ? 1 : 0, 2, 1]);
    if (block) expect(await ctx.database.db.select().from(reservations)).toEqual([{ ...occupied, kind: "block", reason: "Doctor unavailable" }]);
    expect((await ctx.database.db.select().from(bookingRequests))[0].receipt).toEqual(booked);
    expect((await ctx.database.db.select().from(bookingAudit).where(eq(bookingAudit.action, "cancelled")))[0]).toMatchObject({ actorKind: "staff", actorId: ctx.adminId, createdAt: ctx.now });
    expect((await ctx.database.db.execute(sql`select conname from pg_constraint where conname = 'reservation_no_overlap'`)).rows).toHaveLength(1);
    await migrate(ctx.database.db, { migrationsFolder: "./drizzle" });
    expect((await ctx.database.db.select().from(appointments))[0]).toEqual(after);
  });
  it.each([false, true])("replays concurrent cancellations once (block=%s) and rejects changed retry details", async (block) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input()), value = doctorInput(booked.id, block);
    const results = await Promise.all(Array.from({ length: 8 }, () => ctx.doctorService().cancel(ctx.credentials.admin, value)));
    expect(results).toEqual(Array.from({ length: 8 }, () => ({ id: booked.id, status: "cancelled" })));
    for (const change of [{ reason: "Different" }, { rebookingInstruction: "Different" }, { blockOriginalTime: !block }]) {
      await expect(ctx.doctorService().cancel(ctx.credentials.admin, { ...value, ...change })).rejects.toMatchObject({ code: "CANCELLATION_CONFLICT" });
    }
    ctx.now = new Date("2026-11-15T00:00Z");
    expect(await ctx.doctorService().cancel(ctx.credentials.admin, value)).toEqual(results[0]);
    expect(await ctx.counts()).toEqual([1, block ? 1 : 0, 2, 1]);
  });
  it("never changes replacement occupancy on a retry and never overwrites a patient cancellation", async () => {
    const first = await ctx.service.bookPatient(ctx.credentials.patient, input()), value = doctorInput(first.id);
    await ctx.doctorService().cancel(ctx.credentials.admin, value);
    const replacement = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput());
    const before = await ctx.database.db.select().from(reservations);
    await ctx.doctorService().cancel(ctx.credentials.admin, value);
    expect(await ctx.database.db.select().from(reservations)).toEqual(before);
    await ctx.doctorService().cancel(ctx.credentials.admin, doctorInput(replacement.id));
    const patientCancelled = await ctx.service.bookPatient(ctx.credentials.patient, input());
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: patientCancelled.id });
    await expect(ctx.doctorService().cancel(ctx.credentials.admin, doctorInput(patientCancelled.id, true))).rejects.toMatchObject({ code: "CANCELLATION_CONFLICT" });
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, patientCancelled.id)))[0].cancelledByStaffId).toBeNull();
  });
  it("a saved block can be removed normally, and retrying cancellation does not restore it", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input()), value = doctorInput(booked.id, true);
    await ctx.doctorService().cancel(ctx.credentials.admin, value);
    const [block] = await ctx.database.db.select().from(reservations);
    await ctx.schedule.removeBreak(ctx.credentials.admin, { date, id: block.id });
    const replacement = await ctx.service.bookPatient(ctx.credentials.other, input());
    const before = await ctx.database.db.select().from(reservations);
    await ctx.doctorService().cancel(ctx.credentials.admin, value);
    expect(await ctx.database.db.select().from(reservations)).toEqual(before);
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, replacement.id)))[0].status).toBe("confirmed");
  });
  it.each([false, true])("serializes doctor cancellation and patient/clinic rebooking (block=%s)", async (block) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const results = await Promise.allSettled([ctx.doctorService().cancel(ctx.credentials.admin, doctorInput(booked.id, block)), ctx.service.bookForClinic(ctx.credentials.staff, clinicInput()), ctx.service.bookPatient(ctx.credentials.other, input())]);
    expect(results[0].status).toBe("fulfilled");
    expect(results.slice(1).filter((r) => r.status === "fulfilled").length).toBeLessThanOrEqual(block ? 0 : 1);
    expect((await ctx.database.db.select().from(bookingAudit).where(eq(bookingAudit.action, "cancelled")))).toHaveLength(1);
    if (block) expect((await ctx.database.db.select().from(reservations))[0].kind).toBe("block");
  });
  it("patient and doctor racing to cancel produce one audit and no partial block", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const results = await Promise.allSettled([ctx.doctorService().cancel(ctx.credentials.admin, doctorInput(booked.id, true)), ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: booked.id })]);
    expect(results[1].status).toBe("fulfilled");
    const [row] = await ctx.database.db.select().from(appointments);
    expect(row.status).toBe("cancelled");
    expect(await ctx.counts()).toEqual([1, row.cancelledByStaffId ? 1 : 0, 2, 1]);
  });
  it.each(["anonymous", "patient", "other", "staff"])("enforces %s agenda and cancellation permissions", async (role) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const expected = role === "staff" ? 403 : 401;
    expect((await ctx.doctorHandler()(ctx.httpRequest(`appointments?date=${date}`, role))).status).toBe(role === "staff" ? 200 : expected);
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", role, doctorInput(booked.id)))).status).toBe(expected);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it.each(["revoked", "expired", "disabled", "demoted"])("enforces a %s admin’s agenda and cancellation access", async (state) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input()), value = doctorInput(booked.id);
    await ctx.doctorService().cancel(ctx.credentials.admin, value);
    if (state === "revoked") await ctx.database.db.delete(staffSession).where(eq(staffSession.userId, ctx.adminId));
    if (state === "expired") await ctx.database.db.update(staffSession).set({ expiresAt: new Date(0) }).where(eq(staffSession.userId, ctx.adminId));
    if (state === "disabled") await ctx.database.db.update(staffAccess).set({ active: false }).where(eq(staffAccess.userId, ctx.adminId));
    if (state === "demoted") await ctx.database.db.update(staffAccess).set({ role: "staff", adminPinHash: null }).where(eq(staffAccess.userId, ctx.adminId));
    const list = await ctx.doctorHandler()(ctx.httpRequest(`appointments?date=${date}`, "admin"));
    if (state === "demoted") { expect(list.status).toBe(200); expect((await list.json()).appointments[0].canCancel).toBe(false); }
    else expect([401, 403]).toContain(list.status);
    expect([401, 403]).toContain((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", value))).status);
    expect(await ctx.counts()).toEqual([1, 0, 2, 1]);
  });
  it.each(["revoked", "expired", "disabled", "demoted"])("rechecks a %s admin after the doctor lock wait", async (state) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    let passed!: () => void; const authenticated = new Promise<void>((resolve) => { passed = resolve; });
    const guarded = createDoctorAppointmentsService(ctx.database.db, { ...ctx.identity.access, async requireClinicAccess(headers) {
      const principal = await ctx.identity.access.requireClinicAccess(headers); passed(); return principal;
    } }, () => ctx.protection, ctx.clock);
    const blocker = await ctx.database.pool.connect(); let pending: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM doctor_profile WHERE id = 1 FOR UPDATE");
      pending = guarded.cancel(ctx.credentials.admin, doctorInput(booked.id, true));
      const rejected = expect(pending).rejects.toMatchObject({ statusCode: 403 }); await authenticated;
      if (state === "revoked") await ctx.database.db.delete(staffSession).where(eq(staffSession.userId, ctx.adminId));
      if (state === "expired") await ctx.database.db.update(staffSession).set({ expiresAt: new Date(0) }).where(eq(staffSession.userId, ctx.adminId));
      if (state === "disabled") await ctx.database.db.update(staffAccess).set({ active: false }).where(eq(staffAccess.userId, ctx.adminId));
      if (state === "demoted") await ctx.database.db.update(staffAccess).set({ role: "staff", adminPinHash: null }).where(eq(staffAccess.userId, ctx.adminId));
      await blocker.query("COMMIT"); await rejected; expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); await pending?.catch(() => {}); }
  });
  it.each(["started", "past", "completed", "no_show"])("rejects a %s visit without altering occupancy", async (state) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    if (state === "started") ctx.now = new Date(booked.startsAt);
    if (state === "past") ctx.now = new Date(booked.endsAt);
    if (state === "completed" || state === "no_show") await ctx.database.db.update(appointments).set({ status: state }).where(eq(appointments.id, booked.id));
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", doctorInput(booked.id, true)))).status).toBe(409);
    expect((await ctx.doctorService().view(ctx.credentials.admin, date)).appointments[0].canCancel).toBe(false);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("validates strict input, origin and method, and returns a private not-found result", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input()), value = doctorInput(booked.id);
    for (const origin of [null, "https://untrusted.example"]) expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", value, origin))).status).toBe(403);
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", value, baseURL, "DELETE"))).status).toBe(405);
    for (const change of [{ appointmentId: "bad" }, { reason: " " }, { reason: "x".repeat(161) }, { reason: "hidden\nmedical" }, { rebookingInstruction: "x".repeat(301) }, { blockOriginalTime: "true" }, { role: "admin" }, { patientUserId: ctx.patientId }, { status: "cancelled" }]) {
      expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { ...value, ...change }))).status).toBe(400);
    }
    const malformed = new Request(`${baseURL}/api/admin/appointments`, { method: "POST", headers: { origin: baseURL }, body: "{" });
    expect((await ctx.doctorHandler()(malformed)).status).toBe(400);
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", doctorInput(randomUUID())))).status).toBe(404);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it.each([false, true])("rolls back cancellation, metadata and optional block on audit failure (deferred=%s)", async (deferred) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const before = await ctx.database.db.select().from(appointments), occupancy = await ctx.database.db.select().from(reservations);
    await ctx.database.db.execute(sql`CREATE FUNCTION reject_doctor_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private cancellation detail'; END $$`);
    await ctx.database.db.execute(sql.raw(`CREATE ${deferred ? "CONSTRAINT" : ""} TRIGGER reject_doctor_cancellation ${deferred ? "AFTER" : "BEFORE"} INSERT ON booking_audit ${deferred ? "DEFERRABLE INITIALLY DEFERRED" : ""} FOR EACH ROW WHEN (NEW.action = 'cancelled') EXECUTE FUNCTION reject_doctor_cancellation()`));
    try {
      const response = await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", doctorInput(booked.id, true)));
      expect(response.status).toBe(503); expect(await response.text()).not.toContain("private cancellation detail");
      expect(await ctx.database.db.select().from(appointments)).toEqual(before); expect(await ctx.database.db.select().from(reservations)).toEqual(occupancy);
      expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
    } finally { await ctx.database.db.execute(sql`DROP TRIGGER reject_doctor_cancellation ON booking_audit`); await ctx.database.db.execute(sql`DROP FUNCTION reject_doctor_cancellation()`); }
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", doctorInput(booked.id, true)))).status).toBe(200);
  });
  it("redacts contact decryption/configuration failures and can cancel without the encryption key", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const broken = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => { throw new Error("private contact key"); }, ctx.clock);
    const handler = createDoctorAppointmentsHandler(() => broken, () => baseURL);
    const response = await handler(ctx.httpRequest(`appointments?date=${date}`, "admin"));
    expect(response.status).toBe(503); expect(await response.text()).not.toContain("private contact key");
    expect(await broken.cancel(ctx.credentials.admin, doctorInput(booked.id))).toEqual({ id: booked.id, status: "cancelled" });
  });
});

describe("patient appointment cancellation", () => {
  it.each([[7_200_001, false], [7_200_000, false], [7_199_999, true], [1, true]] as const)("records cancellation with %s ms notice, preserving it on retry", async (notice, late) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    ctx.now = new Date(Date.parse(booked.startsAt) - notice);
    const cancelledAt = ctx.now;
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: booked.id });
    const [saved] = await ctx.database.db.select().from(appointments);
    expect(saved).toMatchObject({ status: "cancelled", reservationId: null, patientCancelledAt: cancelledAt, patientCancellationLate: late });
    const patientView = await createPatientAppointmentsService(ctx.database.db, ctx.identity.patientAccess, ctx.clock).view(ctx.credentials.patient);
    expect(patientView.history[0]).toMatchObject({ patientCancellationLate: late });
    expect((await ctx.doctorService().view(ctx.credentials.admin, date)).appointments[0]).toMatchObject({ patientCancellationLate: late });
    ctx.now = new Date(Date.parse(booked.endsAt) + 1);
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: booked.id });
    expect((await ctx.database.db.select().from(appointments))[0]).toEqual(saved);
    expect(await ctx.counts()).toEqual([1, 0, 2, 1]);
    await expect(ctx.database.db.update(appointments).set({ patientCancellationLate: !late }).where(eq(appointments.id, booked.id))).rejects.toThrow();
  });

  it("replays the migration and atomically retains history, releases buffered time and records an audit", async () => {
    await migrate(ctx.database.db, { migrationsFolder: "./drizzle" });
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), timezone: "Asia/Kolkata", bufferBeforeMinutes: 5, bufferAfterMinutes: 10 });
    const slot = (await ctx.schedule.preview(ctx.credentials.admin, date)).slots[0];
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input(slot.startsAt));
    const [before] = await ctx.database.db.select().from(appointments);
    const response = await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel", "patient", { appointmentId: booked.id }));
    expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("private, no-store"); expect(response.headers.get("Vary")).toBe("Cookie");
    expect(await response.json()).toEqual({ appointment: { id: booked.id, status: "cancelled" } });
    expect(await ctx.counts()).toEqual([1, 0, 2, 1]);
    const [after] = await ctx.database.db.select().from(appointments);
    expect(after).toEqual({ ...before, status: "cancelled", reservationId: null, patientCancelledAt: ctx.now, patientCancellationLate: false });
    expect((await ctx.database.db.select().from(bookingRequests))[0].receipt).toEqual(booked);
    const [audit] = await ctx.database.db.select().from(bookingAudit).where(eq(bookingAudit.action, "cancelled"));
    expect(audit).toMatchObject({ appointmentId: booked.id, actorKind: "patient", actorId: ctx.patientId, createdAt: ctx.now });
    expect((await ctx.schedule.preview(ctx.credentials.admin, date)).slots[0]).toEqual(slot);
    const view = await createPatientAppointmentsService(ctx.database.db, ctx.identity.patientAccess, ctx.clock).view(ctx.credentials.patient);
    expect(view.upcoming).toEqual([]); expect(view.history[0]).toMatchObject({ id: booked.id, status: "cancelled" });
    const constraint = await ctx.database.db.execute(sql`select conname from pg_constraint where conname = 'reservation_no_overlap'`);
    expect(constraint.rows).toHaveLength(1);
    await expect(ctx.database.db.insert(bookingAudit).values({ appointmentId: booked.id, action: "cancelled", actorKind: "patient", actorId: ctx.patientId })).rejects.toThrow();
    await expect(ctx.database.db.insert(bookingAudit).values({ appointmentId: booked.id, action: "unknown", actorKind: "patient", actorId: ctx.patientId })).rejects.toThrow();
  });
  it("handles more simultaneous cancellations than the pool size without duplicate events or deadlock", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const results = await Promise.all(Array.from({ length: 8 }, () => ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: booked.id })));
    expect(results).toEqual(Array.from({ length: 8 }, () => ({ id: booked.id, status: "cancelled" })));
    ctx.now = new Date("2026-11-15T00:00Z");
    expect(await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: booked.id })).toEqual(results[0]);
    expect(await ctx.counts()).toEqual([1, 0, 2, 1]);
  });
  it.each(["patient", "staff"])("cannot release the %s booking that later takes the original time", async (actor) => {
    const value = input(), booked = await ctx.service.bookPatient(ctx.credentials.patient, value);
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: booked.id });
    const replacement = actor === "patient" ? await ctx.service.bookPatient(ctx.credentials.other, input()) : await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput());
    const before = await ctx.database.db.select().from(reservations);
    expect((await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: booked.id })).status).toBe("cancelled");
    expect(await ctx.database.db.select().from(reservations)).toEqual(before);
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, replacement.id)))[0].status).toBe("confirmed");
    expect(await ctx.counts()).toEqual([2, 1, 3, 2]);
    // Replaying the original creation receipt must not resurrect its cancelled row.
    expect(await ctx.service.bookPatient(ctx.credentials.patient, value)).toEqual(booked);
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, booked.id)))[0].status).toBe("cancelled");
  });
  it("serializes cancellation with a competing clinic booking for the released time", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const result = await Promise.allSettled([ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: booked.id }), ctx.service.bookForClinic(ctx.credentials.staff, clinicInput())]);
    expect(result[0].status).toBe("fulfilled");
    const rows = await ctx.database.db.select().from(appointments);
    expect(rows.find((row) => row.id === booked.id)).toMatchObject({ status: "cancelled", reservationId: null });
    if (result[1].status === "fulfilled") expect(await ctx.counts()).toEqual([2, 1, 3, 2]);
    else { expect(result[1].reason).toMatchObject({ code: "SLOT_UNAVAILABLE" }); expect(await ctx.counts()).toEqual([1, 0, 2, 1]); }
  });
  it.each(["anonymous", "admin", "staff"])("rejects %s access without changing the appointment", async (role) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const response = await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel", role, { appointmentId: booked.id }));
    expect(response.status).toBe(401); expect(await response.json()).toMatchObject({ code: "SIGN_IN_REQUIRED" });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("hides other-patient and unlinked bookings behind the same not-found response", async () => {
    const other = await ctx.service.bookPatient(ctx.credentials.other, input()), unlinked = await ctx.service.bookForClinic(ctx.credentials.admin, clinicInput(`${date}T09:20:00Z`));
    const results = [];
    for (const id of [other.id, unlinked.id, randomUUID()]) {
      const response = await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel", "patient", { appointmentId: id }));
      expect(response.status).toBe(404); results.push(await response.json());
    }
    expect(results[0]).toEqual(results[1]); expect(results[1]).toEqual(results[2]);
    expect(await ctx.counts()).toEqual([2, 2, 2, 2]);
  });
  it.each(["revoked", "expired", "unverified"])("rejects a %s patient and cancellation retries", async (kind) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: booked.id });
    if (kind === "revoked") await ctx.database.db.delete(patientSession).where(eq(patientSession.userId, ctx.patientId));
    if (kind === "expired") await ctx.database.db.update(patientSession).set({ expiresAt: new Date(0) }).where(eq(patientSession.userId, ctx.patientId));
    if (kind === "unverified") await ctx.database.db.update(patientUser).set({ emailVerified: false }).where(eq(patientUser.id, ctx.patientId));
    expect((await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel", "patient", { appointmentId: booked.id }))).status).toBe(401);
    expect(await ctx.counts()).toEqual([1, 0, 2, 1]);
  });
  it.each(["revoked", "expired", "unverified"])("rechecks a %s patient after waiting for the doctor lock", async (kind) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    let passed!: () => void; const authenticated = new Promise<void>((resolve) => { passed = resolve; });
    const guarded = createPatientCancellationService(ctx.database.db, { async requirePatientAccess(headers) {
      const principal = await ctx.identity.patientAccess.requirePatientAccess(headers); passed(); return principal;
    } }, ctx.clock);
    const blocker = await ctx.database.pool.connect(); let pending: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM doctor_profile WHERE id = 1 FOR UPDATE");
      pending = guarded.cancel(ctx.credentials.patient, { appointmentId: booked.id });
      const rejected = expect(pending).rejects.toMatchObject({ statusCode: 401 });
      await authenticated;
      if (kind === "revoked") await ctx.database.db.delete(patientSession).where(eq(patientSession.userId, ctx.patientId));
      if (kind === "expired") await ctx.database.db.update(patientSession).set({ expiresAt: new Date(0) }).where(eq(patientSession.userId, ctx.patientId));
      if (kind === "unverified") await ctx.database.db.update(patientUser).set({ emailVerified: false }).where(eq(patientUser.id, ctx.patientId));
      await blocker.query("COMMIT"); await rejected;
      expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); await pending?.catch(() => {}); }
  });
  it.each(["started", "past", "completed", "no_show"])("rejects a %s appointment without releasing occupancy", async (state) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    if (state === "started") ctx.now = new Date(booked.startsAt);
    if (state === "past") ctx.now = new Date(booked.endsAt);
    if (state === "completed" || state === "no_show") await ctx.database.db.update(appointments).set({ status: state }).where(eq(appointments.id, booked.id));
    const response = await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel", "patient", { appointmentId: booked.id }));
    expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ code: "CANCELLATION_NOT_ALLOWED" });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("validates origin, method, JSON and strict appointment-only input", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    for (const origin of [null, "https://untrusted.example"]) expect((await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel", "patient", { appointmentId: booked.id }, origin))).status).toBe(403);
    expect((await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel"))).status).toBe(405);
    for (const value of [{ appointmentId: "invalid" }, { appointmentId: booked.id, patientUserId: ctx.patientId }, { appointmentId: booked.id, status: "cancelled" }, { appointmentId: booked.id, role: "admin" }]) {
      expect((await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel", "patient", value))).status).toBe(400);
    }
    const response = await ctx.cancellationHandler()(new Request(`${baseURL}/api/patient/appointments/cancel`, { method: "POST", headers: { cookie: ctx.credentials.patient.get("cookie")!, origin: baseURL }, body: "{" }));
    expect(response.status).toBe(400); expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it.each([false, true])("rolls back a cancellation and released occupancy on failure (deferred=%s)", async (deferred) => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    await ctx.database.db.execute(sql`CREATE FUNCTION reject_patient_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private cancellation failure'; END $$`);
    const when = deferred ? "AFTER" : "BEFORE", constraint = deferred ? "CONSTRAINT" : "", timing = deferred ? "DEFERRABLE INITIALLY DEFERRED" : "";
    await ctx.database.db.execute(sql.raw(`CREATE ${constraint} TRIGGER reject_patient_cancellation ${when} INSERT ON booking_audit ${timing} FOR EACH ROW WHEN (NEW.action = 'cancelled') EXECUTE FUNCTION reject_patient_cancellation()`));
    try {
      const response = await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel", "patient", { appointmentId: booked.id }));
      expect(response.status).toBe(503); expect(await response.text()).not.toContain("private cancellation failure");
      expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
      expect((await ctx.database.db.select().from(appointments))[0]).toMatchObject({ status: "confirmed", reservationId: expect.any(String), patientCancelledAt: null, patientCancellationLate: null });
    } finally { await ctx.database.db.execute(sql`DROP TRIGGER reject_patient_cancellation ON booking_audit`); await ctx.database.db.execute(sql`DROP FUNCTION reject_patient_cancellation()`); }
    expect((await ctx.cancellationHandler()(ctx.httpRequest("appointments/cancel", "patient", { appointmentId: booked.id }))).status).toBe(200);
    expect(await ctx.counts()).toEqual([1, 0, 2, 1]);
  });
});

describe("appointment status updates (completed / no_show)", () => {
  it("allows admin and staff to mark confirmed visits completed or no_show idempotently with audit and rejects conflicts", async () => {
    const first = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const second = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:20:00Z`));
    const cancelled = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:40:00Z`));
    await ctx.doctorService().cancel(ctx.credentials.admin, doctorInput(cancelled.id));

    const completedRes = await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: first.id, status: "completed" }, baseURL, "PATCH"));
    expect(completedRes.status).toBe(200);
    expect(await completedRes.json()).toEqual({ appointment: { id: first.id, status: "completed" } });
    // Identical retry is idempotent without duplicating audit rows.
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: first.id, status: "completed" }, baseURL, "PATCH"))).status).toBe(200);
    expect(await ctx.database.db.select().from(bookingAudit).where(and(eq(bookingAudit.appointmentId, first.id), eq(bookingAudit.action, "completed")))).toHaveLength(1);
    // Conflicting transition from completed to no_show is rejected.
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: first.id, status: "no_show" }, baseURL, "PATCH"))).status).toBe(409);

    // Active staff can mark a confirmed visit as no_show, retaining its reservation record.
    const noShowRes = await ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", { appointmentId: second.id, status: "no_show" }, baseURL, "PATCH"));
    expect(noShowRes.status).toBe(200);
    const [updatedSecond] = await ctx.database.db.select().from(appointments).where(eq(appointments.id, second.id));
    expect(updatedSecond.status).toBe("no_show");
    expect(updatedSecond.reservationId).not.toBeNull();
    expect(await ctx.database.db.select().from(bookingAudit).where(and(eq(bookingAudit.appointmentId, second.id), eq(bookingAudit.action, "no_show")))).toHaveLength(1);

    // Cancelled appointments cannot be marked completed or no_show.
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: cancelled.id, status: "completed" }, baseURL, "PATCH"))).status).toBe(409);
  });

  it("rejects unauthorized actors, disabled staff, bad origins and invalid status values", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input());
    for (const role of ["anonymous", "patient"] as const) {
      expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", role, { appointmentId: booked.id, status: "completed" }, baseURL, "PATCH"))).status).toBe(401);
    }
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: booked.id, status: "completed" }, "https://evil.example", "PATCH"))).status).toBe(403);
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: booked.id, status: "cancelled" }, baseURL, "PATCH"))).status).toBe(400);

    await ctx.database.db.update(staffAccess).set({ active: false }).where(eq(staffAccess.userId, ctx.staffId));
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", { appointmentId: booked.id, status: "no_show" }, baseURL, "PATCH"))).status).toBe(403);
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, booked.id)))[0].status).toBe("confirmed");
  });
});

describe("atomic clinic appointment rescheduling", () => {
  it("moves occupancy atomically, allows repeat reschedules, frees the old slot and keeps identical retries idempotent", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:00:00Z`));
    const firstMove = await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: booked.id, startsAt: `${date}T10:00:00Z` }, baseURL, "PUT"));
    expect(firstMove.status).toBe(200);
    expect(await firstMove.json()).toEqual({
      appointment: { id: booked.id, startsAt: `${date}T10:00:00.000Z`, endsAt: `${date}T10:20:00.000Z`, timezone: "UTC" },
    });

    // Identical retry is idempotent and writes no extra audit row.
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: booked.id, startsAt: `${date}T10:00:00Z` }, baseURL, "PUT"))).status).toBe(200);
    expect(await ctx.database.db.select().from(bookingAudit).where(and(eq(bookingAudit.appointmentId, booked.id), eq(bookingAudit.action, "rescheduled")))).toHaveLength(1);

    // Old 09:00 slot is now free for another booking.
    await expect(ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:00:00Z`))).resolves.toMatchObject({ status: "confirmed" });

    // Staff can reschedule the same appointment a second time (recording a second audit entry).
    const secondMove = await ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", { appointmentId: booked.id, startsAt: `${date}T10:20:00Z` }, baseURL, "PUT"));
    expect(secondMove.status).toBe(200);
    expect(await ctx.database.db.select().from(bookingAudit).where(and(eq(bookingAudit.appointmentId, booked.id), eq(bookingAudit.action, "rescheduled")))).toHaveLength(2);
    const [updated] = await ctx.database.db.select().from(appointments).where(eq(appointments.id, booked.id));
    expect(updated.startsAt.toISOString()).toBe(`${date}T10:20:00.000Z`);
  });

  it("serializes competing reschedules and preserves the original booking untouched on conflict", async () => {
    const first = await ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:00:00Z`));
    const second = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:20:00Z`));
    const target = `${date}T11:00:00Z`;
    const [resA, resB] = await Promise.all([
      ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: first.id, startsAt: target }, baseURL, "PUT")),
      ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", { appointmentId: second.id, startsAt: target }, baseURL, "PUT")),
    ]);
    expect([resA.status, resB.status].sort()).toEqual([200, 409]);

    const loserId = resA.status === 409 ? first.id : second.id;
    const loserOriginalStart = resA.status === 409 ? `${date}T09:00:00.000Z` : `${date}T09:20:00.000Z`;
    const [loser] = await ctx.database.db.select().from(appointments).where(eq(appointments.id, loserId));
    expect(loser.status).toBe("confirmed");
    expect(loser.startsAt.toISOString()).toBe(loserOriginalStart);
    expect(await ctx.counts()).toEqual([2, 2, 3, 2]);
  });

  it("rejects non-confirmed, started, unauthorized, disabled-staff and bad-origin reschedule requests", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:00:00Z`));
    for (const role of ["anonymous", "patient"] as const) {
      expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", role, { appointmentId: booked.id, startsAt: `${date}T10:00:00Z` }, baseURL, "PUT"))).status).toBe(401);
    }
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: booked.id, startsAt: `${date}T10:00:00Z` }, "https://evil.example", "PUT"))).status).toBe(403);
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: booked.id, startsAt: "not-a-timestamp" }, baseURL, "PUT"))).status).toBe(400);

    await ctx.database.db.update(staffAccess).set({ active: false }).where(eq(staffAccess.userId, ctx.staffId));
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", { appointmentId: booked.id, startsAt: `${date}T10:00:00Z` }, baseURL, "PUT"))).status).toBe(403);

    await ctx.doctorService().updateStatus(ctx.credentials.admin, { appointmentId: booked.id, status: "completed" });
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "admin", { appointmentId: booked.id, startsAt: `${date}T10:00:00Z` }, baseURL, "PUT"))).status).toBe(409);
  });
});

describe("staff cancellation of clinic-created appointments", () => {
  const value = (id: string) => ({ appointmentId: id, reason: "Patient requested cancellation" });
  it.each(["admin", "staff"])("allows staff to cancel a booking created by %s, with reason and one audit", async (creator) => {
    const booked = await ctx.service.bookForClinic(ctx.credentials[creator], clinicInput());
    expect((await ctx.doctorService().view(ctx.credentials.staff, date)).appointments[0]).toMatchObject({ canCancel: true, canManageCancellationDetails: false });
    expect((await ctx.doctorService().view(ctx.credentials.admin, date)).appointments[0].canManageCancellationDetails).toBe(true);
    const response = await ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", { ...value(booked.id), reason: "  Patient requested cancellation  " }));
    expect(response.status).toBe(200);
    expect(await ctx.doctorService().cancel(ctx.credentials.staff, value(booked.id))).toEqual({ id: booked.id, status: "cancelled" });
    expect(await ctx.counts()).toEqual([1, 0, 2, 1]);
    expect((await ctx.database.db.select().from(appointments))[0]).toMatchObject({ status: "cancelled", cancelledByStaffId: ctx.staffId, cancellationReason: value(booked.id).reason, originalTimeBlocked: false, patientCancelledAt: null, patientCancellationLate: null });
    expect((await ctx.database.db.select().from(bookingAudit).where(eq(bookingAudit.action, "cancelled")))[0]).toMatchObject({ actorKind: "staff", actorId: ctx.staffId });
    await expect(ctx.doctorService().cancel(ctx.credentials.staff, { ...value(booked.id), reason: "Different reason" })).rejects.toMatchObject({ code: "CANCELLATION_CONFLICT" });
  });
  it("allows another staff member to cancel, and denies patient-created bookings even with matching contact", async () => {
    const booked = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput());
    const otherStaffId = randomUUID();
    await ctx.database.db.insert(staffUser).values({ id: otherStaffId, name: "Another Staff", email: `${otherStaffId}@example.test` });
    await ctx.database.db.insert(staffAccess).values({ userId: otherStaffId, role: "staff" });
    await ctx.database.db.update(appointments).set({ createdByStaffId: otherStaffId }).where(eq(appointments.id, booked.id));
    await ctx.doctorService().cancel(ctx.credentials.staff, value(booked.id));
    const patient = await ctx.service.bookPatient(ctx.credentials.patient, input());
    expect((await ctx.doctorService().view(ctx.credentials.staff, date)).appointments.find((a) => a.id === patient.id)?.canCancel).toBe(false);
    await expect(ctx.doctorService().cancel(ctx.credentials.staff, value(patient.id))).rejects.toMatchObject({ statusCode: 403 });
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, patient.id)))[0].status).toBe("confirmed");
  });
  it.each([{ reason: "" }, { reason: "   " }, { reason: "x".repeat(161) }, { reason: "line\nbreak" }, { source: "clinic" }, { cancelledByStaffId: "forged" }])("rejects invalid reason or forged fields (%j)", async (extra) => {
    const booked = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput());
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", { ...value(booked.id), ...extra }))).status).toBe(400);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it.each([{ blockOriginalTime: true }, { rebookingInstruction: "Try tomorrow" }])("rejects staff admin-only options (%j)", async (extra) => {
    const booked = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput());
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", { ...value(booked.id), ...extra }))).status).toBe(403);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it.each(["started", "completed", "no_show"])("rejects %s clinic visits", async (state) => {
    const booked = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput());
    if (state === "started") ctx.now = new Date(booked.startsAt);
    else await ctx.database.db.update(appointments).set({ status: state as "completed" | "no_show" }).where(eq(appointments.id, booked.id));
    await expect(ctx.doctorService().cancel(ctx.credentials.staff, value(booked.id))).rejects.toMatchObject({ code: "CANCELLATION_NOT_ALLOWED" });
    expect((await ctx.doctorService().view(ctx.credentials.staff, date)).appointments[0].canCancel).toBe(false);
  });
  it.each(["disabled", "revoked", "expired"])("rechecks %s staff after the shared lock wait", async (state) => {
    const booked = await ctx.service.bookForClinic(ctx.credentials.admin, clinicInput());
    let passed!: () => void; const authenticated = new Promise<void>((resolve) => { passed = resolve; });
    const guarded = createDoctorAppointmentsService(ctx.database.db, { async requireClinicAccess(headers) {
      const principal = await ctx.identity.access.requireClinicAccess(headers); passed(); return principal;
    } }, () => ctx.protection, ctx.clock);
    const blocker = await ctx.database.pool.connect(); let pending: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM doctor_profile WHERE id = 1 FOR UPDATE");
      pending = guarded.cancel(ctx.credentials.staff, value(booked.id));
      const rejected = expect(pending).rejects.toMatchObject({ statusCode: 403 }); await authenticated;
      if (state === "disabled") await ctx.database.db.update(staffAccess).set({ active: false }).where(eq(staffAccess.userId, ctx.staffId));
      if (state === "revoked") await ctx.database.db.delete(staffSession).where(eq(staffSession.userId, ctx.staffId));
      if (state === "expired") await ctx.database.db.update(staffSession).set({ expiresAt: new Date(0) }).where(eq(staffSession.userId, ctx.staffId));
      await blocker.query("COMMIT"); await rejected;
      expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); await pending?.catch(() => {}); }
  });
  it("deduplicates concurrent staff cancellations without touching a replacement booking", async () => {
    const booked = await ctx.service.bookForClinic(ctx.credentials.admin, clinicInput());
    await Promise.all(Array.from({ length: 4 }, () => ctx.doctorService().cancel(ctx.credentials.staff, value(booked.id))));
    const replacement = await ctx.service.bookForClinic(ctx.credentials.admin, clinicInput());
    await ctx.doctorService().cancel(ctx.credentials.staff, value(booked.id));
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, replacement.id)))[0].status).toBe("confirmed");
    expect(await ctx.counts()).toEqual([2, 1, 3, 2]);
  });
  it.each([false, true])("rolls back staff cancellation and occupancy on audit failure (deferred=%s)", async (deferred) => {
    const booked = await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput());
    await ctx.database.db.execute(sql`CREATE FUNCTION reject_staff_cancel() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private failure'; END $$`);
    await ctx.database.db.execute(sql.raw(`CREATE ${deferred ? "CONSTRAINT" : ""} TRIGGER reject_staff_cancel ${deferred ? "AFTER" : "BEFORE"} INSERT ON booking_audit ${deferred ? "DEFERRABLE INITIALLY DEFERRED" : ""} FOR EACH ROW WHEN (NEW.action = 'cancelled') EXECUTE FUNCTION reject_staff_cancel()`));
    try {
      expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", value(booked.id)))).status).toBe(503);
      expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
      expect((await ctx.database.db.select().from(appointments))[0]).toMatchObject({ status: "confirmed", cancelledByStaffId: null, cancellationReason: null });
    } finally {
      await ctx.database.db.execute(sql`DROP TRIGGER reject_staff_cancel ON booking_audit`);
      await ctx.database.db.execute(sql`DROP FUNCTION reject_staff_cancel()`);
    }
  });
});
