import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { describe, expect, it } from "vitest";
import { patientSession, patientUser, staffAccess, staffSession } from "@/db/schema/auth";
import { appointments, bookingAudit } from "@/db/schema/booking";
import { clinicSettings } from "@/db/schema/clinic";
import { notifications, whatsappConsents } from "@/db/schema/notifications";
import { reservations } from "@/db/schema/scheduling";
import { createPatientBookingAccess } from "@/modules/booking/access";
import { createClinicBookingAvailability } from "@/modules/booking/clinic-booking";
import { createClinicAvailabilityHandler, createClinicBookingHandler } from "@/modules/booking/clinic-booking-http";
import { createContactProtection } from "@/modules/booking/contact-protection";
import { createPatientBookingHandler } from "@/modules/booking/hosted-http";
import { createPatientAppointmentsService } from "@/modules/booking/patient-appointments";
import { createBookingService } from "@/modules/booking/service";
import { whatsappBookingEvents } from "@/modules/notifications/events";
import { adminEmail, baseURL, clinicInput, configuration, date, input, setupBookingIntegration } from "./booking-fixtures";

const ctx = setupBookingIntegration("booking_test");

describe("patient daily booking limit", () => {
  it.each(["confirmed", "completed", "no_show"] as const)("counts %s visits without creating a partial second booking", async (status) => {
    const original = input(), first = await ctx.service.bookPatient(ctx.credentials.patient, original);
    await ctx.database.db.update(appointments).set({ status }).where(eq(appointments.id, first.id));
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:20:00Z`))).rejects.toMatchObject({ statusCode: 409, code: "PATIENT_DAILY_LIMIT" });
    expect(await ctx.service.bookPatient(ctx.credentials.patient, original)).toEqual(first);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("serializes different-slot requests from the same patient", async () => {
    const results = await Promise.allSettled([ctx.service.bookPatient(ctx.credentials.patient, input()), ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:20:00Z`))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "PATIENT_DAILY_LIMIT" } });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("allows cancel then book again, other patients, other dates and repeated staff bookings", async () => {
    const original = input(), first = await ctx.service.bookPatient(ctx.credentials.patient, original);
    await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: first.id });
    const next = await ctx.service.bookPatient(ctx.credentials.patient, input());
    expect(next.id).not.toBe(first.id);
    expect(await ctx.service.bookPatient(ctx.credentials.patient, original)).toEqual(first);
    await ctx.service.bookPatient(ctx.credentials.other, input(`${date}T09:20:00Z`));
    await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-11T09:00:00Z"));
    await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:40:00Z`));
    await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T10:00:00Z`));
    expect(await ctx.counts()).toEqual([6, 5, 7, 6]);
  });
  it("uses clinic dates across UTC midnight, allowing the next local date", async () => {
    const config = { ...configuration(), timezone: "Asia/Kolkata" };
    config.weeklyHours.forEach((d) => { d.intervals = [{ start: "00:00", end: "02:00" }, { start: "23:00", end: "23:59" }]; });
    await ctx.clinic.save(ctx.credentials.admin, config);
    await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-09T18:30:00Z"));
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-10T17:30:00Z"))).rejects.toMatchObject({ code: "PATIENT_DAILY_LIMIT" });
    await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-10T18:30:00Z"));
    expect(await ctx.counts()).toEqual([2, 2, 2, 2]);
  });
  it.each(["2026-03-08", "2026-11-01"])("uses the full DST local date %s", async (day) => {
    ctx.now = new Date(new Date(`${day}T00:00Z`).getTime() - 86_400_000);
    const config = { ...configuration(), timezone: "America/New_York" };
    config.weeklyHours.forEach((d) => { d.intervals = [{ start: "00:00", end: "04:00" }]; });
    await ctx.clinic.save(ctx.credentials.admin, config);
    const slots = (await ctx.schedule.preview(ctx.credentials.admin, day)).slots;
    await ctx.service.bookPatient(ctx.credentials.patient, input(slots[0].startsAt));
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input(slots.at(-1)!.startsAt))).rejects.toMatchObject({ code: "PATIENT_DAILY_LIMIT" });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
});

describe("shared booking persistence", () => {
  it("replays migrations, retains the exclusion constraint and saves all records before confirming", async () => {
    await migrate(ctx.database.db, { migrationsFolder: "./drizzle" });
    const constraints = await ctx.database.db.execute(sql`select conname from pg_constraint where conname = 'reservation_no_overlap'`);
    expect(constraints.rows).toHaveLength(1);
    const receipt = await ctx.service.bookPatient(ctx.credentials.patient, input());
    expect(receipt).toMatchObject({ status: "confirmed", startsAt: `${date}T09:00:00.000Z`, endsAt: `${date}T09:20:00.000Z`, durationMinutes: 20, timezone: "UTC" });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
    const [appointment] = await ctx.database.db.select().from(appointments), [reservation] = await ctx.database.db.select().from(reservations);
    expect(appointment.patientUserId).toBe(ctx.patientId); expect(appointment.createdByStaffId).toBeNull();
    expect(appointment.reservationId).toBe(reservation.id);
    expect(ctx.protection.decrypt(appointment.id, appointment.contactCiphertext)).toEqual({ name: "Synthetic Patient", email: adminEmail, phone: "+919876543210" });
    expect(JSON.stringify(receipt)).not.toContain(adminEmail);
    expect(JSON.stringify(await ctx.database.db.select().from(bookingAudit))).not.toContain(adminEmail);
    expect((await ctx.schedule.calendar(ctx.credentials.admin, date, "day")).days[0].events.filter((event) => event.kind === "appointment")).toHaveLength(1);
    expect((await ctx.schedule.preview(ctx.credentials.admin, date)).slots).toHaveLength(8);
  });
  it.each(["admin", "staff"])("allows active %s booking without claiming a matching patient email", async (role) => {
    const receipt = await ctx.service.bookForClinic(ctx.credentials[role], clinicInput());
    const [appointment] = await ctx.database.db.select().from(appointments);
    expect(appointment.id).toBe(receipt.id); expect(appointment.patientUserId).toBeNull();
    expect(appointment.createdByStaffId).toBe(role === "admin" ? ctx.adminId : ctx.staffId);
    expect(appointment.source).toBe("clinic");
  });
  it("does not reserve anything when availability is only viewed", async () => {
    expect((await ctx.schedule.preview(ctx.credentials.admin, date)).slots).toHaveLength(9);
    await ctx.schedule.calendar(ctx.credentials.admin, date, "week");
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it("enforces appointment ownership, duration and confirmed occupancy in PostgreSQL", async () => {
    const receipt = await ctx.service.bookPatient(ctx.credentials.patient, input());
    for (const change of [{ patientUserId: null }, { reservationId: null }, { durationMinutes: 30 }]) {
      await expect(ctx.database.db.update(appointments).set(change).where(eq(appointments.id, receipt.id))).rejects.toThrow();
    }
    const [appointment] = await ctx.database.db.select().from(appointments);
    await expect(ctx.database.db.delete(reservations).where(eq(reservations.id, appointment.reservationId!))).rejects.toThrow();
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("requires configured clinic settings", async () => {
    await ctx.database.db.delete(clinicSettings);
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input())).rejects.toMatchObject({ code: "CLINIC_NOT_READY" });
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it("snapshots buffers and timezone, keeps touching bookings valid and enforces DB non-overlap", async () => {
    const config = { ...configuration(), timezone: "Asia/Kolkata", bufferBeforeMinutes: 10, bufferAfterMinutes: 5 };
    await ctx.clinic.save(ctx.credentials.admin, config);
    const first = await ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:10:00+05:30`));
    await ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:45:00+05:30`));
    const rows = await ctx.database.db.select().from(reservations).orderBy(reservations.startsAt);
    expect(first).toMatchObject({ startsAt: `${date}T03:40:00.000Z`, endsAt: `${date}T04:00:00.000Z`, bufferBeforeMinutes: 10, bufferAfterMinutes: 5, timezone: "Asia/Kolkata" });
    expect(rows[0].startsAt.toISOString()).toBe(`${date}T03:30:00.000Z`);
    expect(rows[0].endsAt).toEqual(rows[1].startsAt);
    await expect(ctx.database.db.insert(reservations).values({ doctorId: 1, kind: "appointment", startsAt: rows[0].startsAt, endsAt: rows[0].endsAt })).rejects.toThrow();
    await ctx.clinic.save(ctx.credentials.admin, { ...config, durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 0 });
    expect((await ctx.database.db.select().from(appointments))[0].durationMinutes).toBe(20);
    expect((await ctx.database.db.select().from(reservations)).find((row) => row.id === rows[0].id)).toEqual(rows[0]);
  });
  it("serializes competing patient/admin/staff bookings so exactly one commits", async () => {
    const results = await Promise.allSettled([ctx.service.bookPatient(ctx.credentials.patient, input()), ctx.service.bookForClinic(ctx.credentials.admin, clinicInput()), ctx.service.bookForClinic(ctx.credentials.staff, clinicInput())]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of results.filter((entry) => entry.status === "rejected")) expect(result.reason).toMatchObject({ statusCode: 409, code: "SLOT_UNAVAILABLE" });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("allows simultaneous non-overlapping patient and clinic bookings", async () => {
    const results = await Promise.all([ctx.service.bookPatient(ctx.credentials.patient, input()), ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:20:00Z`))]);
    expect(results[0].id).not.toBe(results[1].id);
    expect(await ctx.counts()).toEqual([2, 2, 2, 2]);
  });
  it("maps a database exclusion failure to a safe conflict and rolls back", async () => {
    // Simulate a writer that bypasses the doctor lock after the availability read.
    await ctx.database.db.execute(sql`CREATE FUNCTION conflicting_reservation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.kind = 'appointment' THEN INSERT INTO reservations (doctor_id, kind, starts_at, ends_at) VALUES (1, 'block', NEW.starts_at, NEW.ends_at); END IF;
      RETURN NEW; END $$`);
    await ctx.database.db.execute(sql`CREATE TRIGGER conflicting_reservation BEFORE INSERT ON reservations FOR EACH ROW EXECUTE FUNCTION conflicting_reservation()`);
    try {
      await expect(ctx.service.bookPatient(ctx.credentials.patient, input())).rejects.toMatchObject({ statusCode: 409, code: "SLOT_UNAVAILABLE" });
      expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
    } finally {
      await ctx.database.db.execute(sql`DROP TRIGGER conflicting_reservation ON reservations`);
      await ctx.database.db.execute(sql`DROP FUNCTION conflicting_reservation()`);
    }
  });
  it("serializes identical retries and returns the original confirmation even after rules change", async () => {
    const value = clinicInput();
    const results = await Promise.all(Array.from({ length: 6 }, () => ctx.service.bookForClinic(ctx.credentials.staff, value)));
    for (const result of results) expect(result).toEqual(results[0]);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), durationMinutes: 40 });
    expect(await ctx.service.bookForClinic(ctx.credentials.staff, { ...value, startsAt: `${date}T14:30:00+05:30`, name: " Synthetic Patient ", email: " DOCTOR@example.test ", phone: "+919876543210" })).toEqual(results[0]);
  });
  it("rejects changed payloads and expired request keys without allocating another slot", async () => {
    const value = input(); await ctx.service.bookPatient(ctx.credentials.patient, value);
    for (const change of [{ name: "Other Name" }, { phone: "+919876543211" }, { startsAt: `${date}T09:20:00Z` }]) {
      await expect(ctx.service.bookPatient(ctx.credentials.patient, { ...value, ...change })).rejects.toMatchObject({ code: "REQUEST_KEY_CONFLICT" });
    }
    ctx.now = new Date("2026-11-10T08:00:00Z");
    await expect(ctx.service.bookPatient(ctx.credentials.patient, value)).rejects.toMatchObject({ code: "REQUEST_KEY_CONFLICT" });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("scopes retry keys by authenticated actor and boundary", async () => {
    const value = input(); const original = await ctx.service.bookPatient(ctx.credentials.patient, value);
    await expect(ctx.service.bookPatient(ctx.credentials.other, value)).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
    const other = await ctx.service.bookPatient(ctx.credentials.other, { ...value, startsAt: `${date}T09:20:00Z` });
    const staff = await ctx.service.bookForClinic(ctx.credentials.admin, { ...clinicInput(`${date}T09:40:00Z`), requestId: value.requestId });
    expect(new Set([original.id, other.id, staff.id]).size).toBe(3);
    const owners = await ctx.database.db.select().from(appointments);
    expect(owners.find((row) => row.id === other.id)?.patientUserId).toBe(ctx.otherPatientId);
    expect(owners.find((row) => row.id === staff.id)?.patientUserId).toBeNull();
  });
  it.each([false, true])("rolls back every record on an injected %s-deferred database failure, allowing safe retry", async (deferred) => {
    await ctx.database.db.execute(sql`CREATE FUNCTION reject_booking_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic booking failure'; END $$`);
    await ctx.database.db.execute(sql.raw(deferred
      ? "CREATE CONSTRAINT TRIGGER reject_booking_receipt AFTER INSERT ON booking_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_booking_receipt()"
      : "CREATE TRIGGER reject_booking_receipt BEFORE INSERT ON booking_requests FOR EACH ROW EXECUTE FUNCTION reject_booking_receipt()"));
    const value = input();
    try {
      await expect(ctx.service.bookPatient(ctx.credentials.patient, value)).rejects.toThrow();
      expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
    } finally {
      await ctx.database.db.execute(sql`DROP TRIGGER reject_booking_receipt ON booking_requests`);
      await ctx.database.db.execute(sql`DROP FUNCTION reject_booking_receipt()`);
    }
    expect((await ctx.service.bookPatient(ctx.credentials.patient, value)).status).toBe("confirmed");
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
});

describe("authoritative booking checks", () => {
  it("rejects anonymous and wrong-boundary sessions even for the same email", async () => {
    for (const role of ["anonymous", "admin", "staff"]) await expect(ctx.service.bookPatient(ctx.credentials[role], input())).rejects.toMatchObject({ statusCode: 401 });
    for (const role of ["anonymous", "patient"]) await expect(ctx.service.bookForClinic(ctx.credentials[role], clinicInput())).rejects.toBeDefined();
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it("rejects forged ownership, role, email and duration fields", async () => {
    for (const extra of [{ patientUserId: ctx.otherPatientId }, { role: "admin" }, { email: "forged@example.test" }, { durationMinutes: 60 }]) {
      await expect(ctx.service.bookPatient(ctx.credentials.patient, { ...input(), ...extra })).rejects.toThrow();
    }
    await expect(ctx.service.bookForClinic(ctx.credentials.admin, { ...clinicInput(), patientUserId: ctx.patientId })).rejects.toThrow();
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it("rejects disabled staff and revoked/expired/unverified patient sessions, including retries", async () => {
    const value = input(); await ctx.service.bookPatient(ctx.credentials.patient, value);
    await ctx.database.db.update(staffAccess).set({ active: false }).where(eq(staffAccess.userId, ctx.staffId));
    await expect(ctx.service.bookForClinic(ctx.credentials.staff, clinicInput(`${date}T09:20:00Z`))).rejects.toBeDefined();
    await ctx.database.db.update(patientUser).set({ emailVerified: false }).where(eq(patientUser.id, ctx.patientId));
    await expect(ctx.service.bookPatient(ctx.credentials.patient, value)).rejects.toMatchObject({ statusCode: 401 });
    await ctx.database.db.update(patientUser).set({ emailVerified: true }).where(eq(patientUser.id, ctx.patientId));
    await ctx.database.db.update(patientSession).set({ expiresAt: new Date(0) }).where(eq(patientSession.userId, ctx.patientId));
    await expect(ctx.service.bookPatient(ctx.credentials.patient, value)).rejects.toMatchObject({ statusCode: 401 });
    await ctx.database.db.delete(patientSession).where(eq(patientSession.userId, ctx.patientId));
    await expect(ctx.service.bookPatient(ctx.credentials.patient, value)).rejects.toMatchObject({ statusCode: 401 });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it.each(["disabled", "revoked", "expired"])("rechecks %s staff access after waiting for the schedule lock", async (state) => {
    const blocker = await ctx.database.pool.connect();
    let passed!: () => void;
    const authenticated = new Promise<void>((resolve) => { passed = resolve; });
    const guarded = createBookingService(ctx.database.db, {
      requirePatientAccess: createPatientBookingAccess(ctx.identity.patient),
      async requireClinicAccess(headers) { const principal = await ctx.identity.access.requireClinicAccess(headers); passed(); return principal; },
    }, ctx.protection, ctx.clock);
    let pending: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM doctor_profile WHERE id = 1 FOR UPDATE");
      pending = guarded.bookForClinic(ctx.credentials.staff, clinicInput());
      const rejected = expect(pending).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      await authenticated;
      if (state === "disabled") await ctx.database.db.update(staffAccess).set({ active: false }).where(eq(staffAccess.userId, ctx.staffId));
      if (state === "revoked") await ctx.database.db.delete(staffSession).where(eq(staffSession.userId, ctx.staffId));
      if (state === "expired") await ctx.database.db.update(staffSession).set({ expiresAt: new Date(0) }).where(eq(staffSession.userId, ctx.staffId));
      await blocker.query("COMMIT");
      await rejected;
      expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); await pending?.catch(() => {}); }
  });
  it("rejects stale, closed, off-grid, occupied and past slots", async () => {
    const value = input(); expect((await ctx.schedule.preview(ctx.credentials.admin, date)).slots).toHaveLength(9);
    await ctx.schedule.addBreak(ctx.credentials.admin, { date, start: "09:00", end: "09:20" });
    await expect(ctx.service.bookPatient(ctx.credentials.patient, value)).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:21:00Z`))).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "closed" });
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T10:00:00Z`))).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-08T09:00:00Z"))).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
    expect(await ctx.counts()).toEqual([0, 1, 0, 0]);
  });
  it("applies minimum notice, horizon, special hours and changed duration at confirmation time", async () => {
    ctx.now = new Date(`${date}T08:30:00Z`);
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), minLeadMinutes: 60, bookingHorizonDays: 1 });
    for (const start of [`${date}T09:20:00Z`, "2026-11-11T09:00:00Z"]) await expect(ctx.service.bookPatient(ctx.credentials.patient, input(start))).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "custom", intervals: [{ start: "10:00", end: "11:00" }] });
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), durationMinutes: 30 });
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T10:20:00Z`))).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
    expect((await ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T10:00:00Z`))).endsAt).toBe(`${date}T10:30:00.000Z`);
  });
  it("preserves booked occupancy against holidays, shortened hours and overlapping breaks", async () => {
    await ctx.service.bookPatient(ctx.credentials.patient, input());
    await expect(ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "closed" })).rejects.toMatchObject({ statusCode: 409 });
    await expect(ctx.schedule.addBreak(ctx.credentials.admin, { date, start: "09:00", end: "09:20" })).rejects.toMatchObject({ statusCode: 409 });
    const config = configuration(); config.weeklyHours[1].intervals = [{ start: "10:00", end: "12:00" }];
    await expect(ctx.clinic.save(ctx.credentials.admin, config)).rejects.toMatchObject({ statusCode: 409 });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("serializes competing holiday and booking writes without an invalid appointment", async () => {
    const results = await Promise.allSettled([ctx.service.bookPatient(ctx.credentials.patient, input()), ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "closed" })]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const view = await ctx.schedule.preview(ctx.credentials.admin, date);
    if (results[0].status === "fulfilled") { expect(view.override).toBeNull(); expect(await ctx.counts()).toEqual([1, 1, 1, 1]); }
    else { expect(view.override?.mode).toBe("closed"); expect(await ctx.counts()).toEqual([0, 0, 0, 0]); }
  });
  it.each(["2026-03-08", "2026-11-01"])("uses the existing DST-safe slot engine on %s", async (day) => {
    ctx.now = new Date(`${day}T00:00:00Z`);
    const config = { ...configuration(), timezone: "America/New_York" };
    config.weeklyHours.forEach((entry) => { entry.intervals = [{ start: "00:00", end: "05:00" }]; });
    await ctx.clinic.save(ctx.credentials.admin, config);
    const slots = (await ctx.schedule.preview(ctx.credentials.admin, day)).slots;
    expect(slots.length).toBeGreaterThan(0);
    const chosen = slots.at(-1)!;
    const receipt = await ctx.service.bookPatient(ctx.credentials.patient, input(chosen.startsAt));
    expect(receipt.endsAt).toBe(chosen.endsAt);
    expect(Date.parse(receipt.endsAt) - Date.parse(receipt.startsAt)).toBe(20 * 60_000);
    const ambiguousOrMissing = day === "2026-11-01" ? `${day}T05:20:00Z` : `${day}T07:10:00Z`;
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input(ambiguousOrMissing))).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
  });
  it("finds an earlier-date reservation crossing clinic midnight", async () => {
    const config = configuration(); config.weeklyHours[1].intervals = [{ start: "00:00", end: "01:00" }];
    await ctx.clinic.save(ctx.credentials.admin, config);
    await ctx.database.db.insert(reservations).values({ doctorId: 1, kind: "block", startsAt: new Date("2026-11-09T23:50Z"), endsAt: new Date(`${date}T00:20Z`) });
    await expect(ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T00:00:00Z`))).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
    expect((await ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T00:20:00Z`))).status).toBe("confirmed");
  });
});

describe("hosted patient booking HTTP", () => {
  const defaultDay = async () => {
    const response = await ctx.availabilityHandler()(ctx.httpRequest("availability"));
    expect(response.status).toBe(200);
    return (await response.json()).availability;
  };
  const selectedDay = async (day = date) => {
    const response = await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${day}`));
    expect(response.status).toBe(200);
    return (await response.json()).availability;
  };
  it("retains booked candidates without exposing another patient's data and releases cancellations on refresh", async () => {
    const booked = await ctx.service.bookPatient(ctx.credentials.other, input());
    await ctx.schedule.addBreak(ctx.credentials.admin, { date, start: "09:20", end: "09:40", reason: "private break" });
    const before = await ctx.counts(), view = await selectedDay();
    expect(view.slots).toHaveLength(8);
    expect(view.slots[0]).toEqual({ startsAt: `${date}T09:00:00.000Z`, endsAt: `${date}T09:20:00.000Z`, label: "9:00 AM – 9:20 AM", availability: "unavailable" });
    expect(view.slots[1].startsAt).toBe(`${date}T09:40:00.000Z`);
    for (const slot of view.slots) expect(Object.keys(slot).sort()).toEqual(["availability", "endsAt", "label", "startsAt"]);
    for (const secret of [booked.id, ctx.otherPatientId, "Synthetic Patient", "98765", "other@example.test", "private break", "reservationId", "occupiedStart"]) expect(JSON.stringify(view)).not.toContain(secret);
    expect(await ctx.counts()).toEqual(before);
    expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", input()))).status).toBe(409);
    await ctx.cancellationService().cancel(ctx.credentials.other, { appointmentId: booked.id });
    expect((await selectedDay()).slots[0].availability).toBe("available");
  });
  it("skips fully booked default dates but retains unavailable candidates on explicit selection", async () => {
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), durationMinutes: 180, bookingHorizonDays: 1 });
    ctx.now = new Date("2026-11-09T10:00Z");
    await ctx.service.bookForClinic(ctx.credentials.admin, clinicInput(`${date}T09:00:00Z`));
    // Today is elapsed; tomorrow's sole candidate is occupied.
    expect(await defaultDay()).toMatchObject({ date: "2026-11-09", slots: [], noAvailableDates: true });
    const explicit = await selectedDay();
    expect(explicit).toMatchObject({ date, noAvailableDates: false, closed: false });
    expect(explicit.slots.map((slot: { availability: string }) => slot.availability)).toEqual(["unavailable"]);
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), durationMinutes: 180, bookingHorizonDays: 2 });
    expect(await defaultDay()).toMatchObject({ date: "2026-11-11", noAvailableDates: false });
  });
  it("uses saved appointment buffers against changed grid rules and retains special hours", async () => {
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), bufferBeforeMinutes: 5, bufferAfterMinutes: 5 });
    await ctx.service.bookForClinic(ctx.credentials.admin, clinicInput(`${date}T09:05:00Z`));
    await ctx.clinic.save(ctx.credentials.admin, configuration());
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "custom", intervals: [{ start: "09:00", end: "10:00" }] });
    expect((await selectedDay()).slots.map((slot: { availability: string }) => slot.availability)).toEqual(["unavailable", "unavailable", "available"]);
    await ctx.schedule.addBreak(ctx.credentials.admin, { date, start: "09:40", end: "10:00" });
    expect((await selectedDay()).slots).toHaveLength(2);
  });
  it.each(["2026-03-08", "2026-11-01"])("refreshes occupied and cancelled candidates across DST on %s", async (day) => {
    ctx.now = new Date(`${day}T00:00Z`);
    const config = { ...configuration(), timezone: "America/New_York", bufferBeforeMinutes: 5, bufferAfterMinutes: 5 };
    config.weeklyHours.forEach((entry) => { entry.intervals = [{ start: "00:00", end: "05:00" }]; });
    await ctx.clinic.save(ctx.credentials.admin, config);
    const free = await selectedDay(day), chosen = free.slots.at(-1);
    const booked = await ctx.service.bookPatient(ctx.credentials.other, input(chosen.startsAt));
    const occupied = await selectedDay(day);
    expect(occupied.slots).toHaveLength(free.slots.length);
    expect(occupied.slots.at(-1)).toEqual({ ...chosen, availability: "unavailable" });
    await ctx.cancellationService().cancel(ctx.credentials.other, { appointmentId: booked.id });
    expect((await selectedDay(day)).slots).toEqual(free.slots);
  });
  it("keeps today selected when it still has bookable slots", async () => {
    const view = await defaultDay();
    expect(view).toMatchObject({ today: "2026-11-09", date: "2026-11-09", noAvailableDates: false });
    expect(view.slots[0].startsAt).toBe("2026-11-09T09:00:00.000Z");
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it.each(["after closing", "date closure", "weekly closure", "fully occupied"])("selects the next available day when today is unavailable: %s", async (reason) => {
    if (reason === "after closing") ctx.now = new Date("2026-11-09T12:00:00Z");
    if (reason === "date closure") await ctx.schedule.saveOverride(ctx.credentials.admin, { date: "2026-11-09", mode: "closed" });
    if (reason === "weekly closure") {
      const config = configuration(); config.weeklyHours[0].intervals = []; await ctx.clinic.save(ctx.credentials.admin, config);
    }
    if (reason === "fully occupied") await ctx.database.db.insert(reservations).values({ doctorId: 1, kind: "block", startsAt: new Date("2026-11-09T09:00Z"), endsAt: new Date("2026-11-09T12:00Z") });
    const before = await ctx.counts(), view = await defaultDay();
    expect(view).toMatchObject({ today: "2026-11-09", date, closed: false, noAvailableDates: false });
    expect(view.slots[0].startsAt).toBe(`${date}T09:00:00.000Z`); expect(await ctx.counts()).toEqual(before);
    const explicit = await (await ctx.availabilityHandler()(ctx.httpRequest("availability?date=2026-11-09"))).json();
    expect(explicit.availability).toMatchObject({ date: "2026-11-09", slots: [], noAvailableDates: false });
  });
  it("skips multiple closed or occupied dates instead of assuming tomorrow is available", async () => {
    ctx.now = new Date("2026-11-09T12:00Z");
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "closed", reason: "private holiday note" });
    await ctx.database.db.insert(reservations).values({ doctorId: 1, kind: "block", startsAt: new Date("2026-11-11T09:00Z"), endsAt: new Date("2026-11-11T12:00Z"), reason: "private break note" });
    const view = await defaultDay(); expect(view.date).toBe("2026-11-12"); expect(view.slots).toHaveLength(9);
    expect(JSON.stringify(view)).not.toContain("private"); expect(await ctx.counts()).toEqual([0, 1, 0, 0]);
  });
  it("respects minimum notice when finding the first bookable date", async () => {
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), minLeadMinutes: 2880 });
    expect((await defaultDay()).date).toBe("2026-11-11"); expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it("reports an empty booking window without going beyond its last date", async () => {
    ctx.now = new Date("2026-11-09T12:00Z");
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), bookingHorizonDays: 1 });
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "closed" });
    expect(await defaultDay()).toMatchObject({ today: "2026-11-09", date: "2026-11-09", lastDate: date, slots: [], noAvailableDates: true });
    const explicit = await (await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${date}`))).json();
    expect(explicit.availability).toMatchObject({ date, closed: true, noAvailableDates: false }); expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it("honors the exact horizon time even when the last calendar date has opening hours", async () => {
    const config = { ...configuration(), bookingHorizonDays: 1 }; config.weeklyHours[0].intervals = [];
    await ctx.clinic.save(ctx.credentials.admin, config);
    // Tomorrow's 9 AM opening is beyond now + one day (tomorrow at 8 AM).
    expect(await defaultDay()).toMatchObject({ lastDate: date, slots: [], noAvailableDates: true });
  });
  it("uses the clinic's current date when it differs from the UTC date", async () => {
    ctx.now = new Date("2026-11-09T20:00Z");
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), timezone: "Asia/Kolkata" });
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "closed" });
    const view = await defaultDay(); expect(view).toMatchObject({ today: date, date: "2026-11-11", timezone: "Asia/Kolkata" });
    expect(view.slots[0].startsAt).toBe("2026-11-11T03:30:00.000Z");
  });
  it.each(["2026-03-08", "2026-11-01"])("finds the next clinic date across DST on %s", async (day) => {
    ctx.now = new Date(day === "2026-03-08" ? "2026-03-07T23:00Z" : "2026-10-31T22:00Z");
    const config = { ...configuration(), timezone: "America/New_York" };
    config.weeklyHours.forEach((entry) => { entry.intervals = [{ start: "00:00", end: "05:00" }]; });
    await ctx.clinic.save(ctx.credentials.admin, config);
    const view = await defaultDay(); expect(view.date).toBe(day);
    expect(view.slots).toEqual((await ctx.schedule.preview(ctx.credentials.admin, day)).slots.map(({ startsAt, endsAt, label }) => ({ startsAt, endsAt, label, availability: "available" })));
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it("distinguishes missing-key setup failure before a booking attempt and permits recovery", async () => {
    const notReady = createPatientBookingHandler(() => { createContactProtection(undefined); return ctx.service; }, () => baseURL);
    const response = await notReady(ctx.httpRequest("bookings", "patient", input()));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "BOOKING_NOT_READY", error: "Online booking is temporarily unavailable. Please try again or contact the clinic." });
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
    expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", input()))).status).toBe(200);
  });
  it("allows tomorrow within the clinic window unless a saved closure replaces weekly hours", async () => {
    ctx.now = new Date("2026-11-09T15:30:00Z");
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), timezone: "Asia/Kolkata", minLeadMinutes: 60, bookingHorizonDays: 15 });
    const read = async () => (await (await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${date}`))).json()).availability;
    const tomorrow = await read();
    expect(tomorrow).toMatchObject({ today: "2026-11-09", date, lastDate: "2026-11-24", closed: false });
    expect(tomorrow.slots[0].startsAt).toBe(`${date}T03:30:00.000Z`);
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "closed", reason: "private closure" });
    expect(await read()).toMatchObject({ closed: true, slots: [] });
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "weekly" });
    expect((await read()).slots).toEqual(tomorrow.slots);
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it("returns free visit times and verified email without internal occupancy or notes", async () => {
    await ctx.schedule.addBreak(ctx.credentials.admin, { date, start: "09:00", end: "09:20", reason: "private staff note" });
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "custom", intervals: [{ start: "09:00", end: "11:00" }], reason: "internal override note" });
    const response = await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${date}&patientUserId=${ctx.otherPatientId}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store"); expect(response.headers.get("Vary")).toBe("Cookie");
    const data = await response.json();
    expect(data.email).toBe(adminEmail);
    expect(data.availability).toMatchObject({ clinicName: "Booking Test", doctorName: "Synthetic Doctor", timezone: "UTC", date });
    expect(data.availability.slots).toEqual((await ctx.schedule.preview(ctx.credentials.admin, date)).slots.map(({ startsAt, endsAt, label }) => ({ startsAt, endsAt, label, availability: "available" })));
    for (const secret of ["private staff note", "internal override note", "occupiedStart", "blocks", "override", "patientUserId", ctx.patientId, "session", "token"]) expect(JSON.stringify(data)).not.toContain(secret);
    expect(await ctx.counts()).toEqual([0, 1, 0, 0]);
  });
  it.each(["anonymous", "admin", "staff"])("rejects %s cookies for availability and confirmation", async (role) => {
    for (const response of [await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${date}`, role)), await ctx.bookingHandler()(ctx.httpRequest("bookings", role, input()))]) {
      expect(response.status).toBe(401); expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await response.json()).toMatchObject({ code: "SIGN_IN_REQUIRED" });
    }
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it.each(["revoked", "expired", "unverified"])("rejects %s patients for reads, writes and successful-request retries", async (kind) => {
    const value = input(); expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", value))).status).toBe(200);
    if (kind === "revoked") await ctx.database.db.delete(patientSession).where(eq(patientSession.userId, ctx.patientId));
    if (kind === "expired") await ctx.database.db.update(patientSession).set({ expiresAt: new Date(0) }).where(eq(patientSession.userId, ctx.patientId));
    if (kind === "unverified") await ctx.database.db.update(patientUser).set({ emailVerified: false }).where(eq(patientUser.id, ctx.patientId));
    expect((await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${date}`))).status).toBe(401);
    expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", value))).status).toBe(401);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("checks trusted origin, method, JSON and strict booking fields", async () => {
    for (const origin of [null, "https://untrusted.example"]) expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", input(), origin))).status).toBe(403);
    expect((await ctx.bookingHandler()(ctx.httpRequest("bookings"))).status).toBe(405);
    expect((await ctx.availabilityHandler()(ctx.httpRequest("availability", "patient", {}))).status).toBe(405);
    for (const extra of [{ email: "forged@example.test" }, { patientUserId: ctx.otherPatientId }, { role: "admin" }, { endsAt: `${date}T12:00:00Z` }, { phone: "123" }, { requestId: "invalid" }]) {
      expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", { ...input(), ...extra }))).status).toBe(400);
    }
    const malformed = new Request(`${baseURL}/api/patient/bookings`, { method: "POST", headers: { cookie: ctx.credentials.patient.get("cookie")!, origin: baseURL, "Content-Type": "application/json" }, body: "{" });
    expect((await ctx.bookingHandler()(malformed)).status).toBe(400);
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it("commits one explicitly owned appointment and returns a private minimal receipt", async () => {
    const response = await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", input()));
    expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const { receipt } = await response.json();
    expect(receipt).toMatchObject({ status: "confirmed", startsAt: `${date}T09:00:00.000Z` });
    expect(JSON.stringify(receipt)).not.toContain(adminEmail); expect(JSON.stringify(receipt)).not.toContain("contact");
    const [saved] = await ctx.database.db.select().from(appointments);
    expect(saved.patientUserId).toBe(ctx.patientId);
    expect(ctx.protection.decrypt(saved.id, saved.contactCiphertext)).toEqual({ name: "Synthetic Patient", phone: "+919876543210", email: adminEmail });
    const listing = createPatientAppointmentsService(ctx.database.db, ctx.identity.patientAccess, ctx.clock);
    expect((await listing.list(ctx.credentials.patient)).map((row) => row.id)).toEqual([receipt.id]);
    expect(await listing.list(ctx.credentials.other)).toEqual([]);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("replays simultaneous confirmations and a lost-response retry even after slot rules change", async () => {
    const value = input();
    const responses = await Promise.all([ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", value)), ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", value))]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const data = await Promise.all(responses.map((response) => response.json())); expect(data[0]).toEqual(data[1]);
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), durationMinutes: 30 });
    expect(await (await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", value))).json()).toEqual(data[0]);
    expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", { ...value, name: "Changed" }))).status).toBe(409);
    ctx.now = new Date(ctx.now.getTime() + 24 * 60 * 60_000);
    expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", value))).status).toBe(409);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("competes with receptionist booking under the shared lock and refreshes occupied times", async () => {
    const results = await Promise.allSettled([ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", input())), ctx.service.bookForClinic(ctx.credentials.staff, clinicInput())]);
    const patient = results[0]; expect(patient.status).toBe("fulfilled");
    if (patient.status !== "fulfilled") return;
    if (patient.value.status === 200) expect(results[1].status).toBe("rejected");
    else { expect(patient.value.status).toBe(409); expect(await patient.value.json()).toMatchObject({ code: "SLOT_UNAVAILABLE" }); expect(results[1].status).toBe("fulfilled"); }
    const { availability } = await (await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${date}`))).json();
    expect(availability.slots.find((slot: { startsAt: string }) => slot.startsAt === `${date}T09:00:00.000Z`)).toMatchObject({ availability: "unavailable" });
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("reports closed dates, booking-window validation and an unconfigured clinic safely", async () => {
    for (const value of ["2026-02-30", "not-a-date", "2026-11-08", "2027-01-01"]) expect((await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${value}`))).status).toBe(400);
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "closed", reason: "private reason" });
    const closed = await (await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${date}`))).json();
    expect(closed.availability.slots).toEqual([]); expect(JSON.stringify(closed)).not.toContain("private reason");
    await ctx.database.db.delete(clinicSettings);
    expect((await (await ctx.availabilityHandler()(ctx.httpRequest("availability"))).json()).availability.configured).toBe(false);
    expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", input()))).status).toBe(409);
  });
  it.each(["2026-03-08", "2026-11-01"])("matches admin slot rules and UTC instants across DST on %s", async (day) => {
    ctx.now = new Date(`${day}T00:00:00Z`);
    const config = { ...configuration(), timezone: "America/New_York", bufferBeforeMinutes: 5, bufferAfterMinutes: 5 };
    config.weeklyHours.forEach((entry) => { entry.intervals = [{ start: "00:00", end: "05:00" }]; });
    await ctx.clinic.save(ctx.credentials.admin, config);
    const { availability } = await (await ctx.availabilityHandler()(ctx.httpRequest(`availability?date=${day}`))).json();
    expect(availability.slots).toEqual((await ctx.schedule.preview(ctx.credentials.admin, day)).slots.map(({ startsAt, endsAt, label }) => ({ startsAt, endsAt, label, availability: "available" })));
    const chosen = availability.slots.at(-1);
    const response = await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", input(chosen.startsAt)));
    expect(response.status).toBe(200); expect((await response.json()).receipt.endsAt).toBe(chosen.endsAt);
  });
  it("redacts database failures, rolls back and can retry the same HTTP request", async () => {
    await ctx.database.db.execute(sql`CREATE FUNCTION fail_hosted_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'secret internal database detail'; END $$`);
    await ctx.database.db.execute(sql`CREATE TRIGGER fail_hosted_audit BEFORE INSERT ON booking_audit FOR EACH ROW EXECUTE FUNCTION fail_hosted_audit()`);
    const value = input();
    try {
      const response = await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", value));
      expect(response.status).toBe(503); expect(await response.text()).not.toContain("secret internal"); expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
    } finally { await ctx.database.db.execute(sql`DROP TRIGGER fail_hosted_audit ON booking_audit`); await ctx.database.db.execute(sql`DROP FUNCTION fail_hosted_audit()`); }
    expect((await ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", value))).status).toBe(200); expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
});

describe("clinic booking endpoints and receptionist agenda", () => {
  const handler = () => createClinicBookingHandler(() => ctx.service, () => baseURL);
  const times = () => createClinicAvailabilityHandler(() => createClinicBookingAvailability(ctx.database.db, ctx.identity.access, ctx.clock));
  it.each(["admin", "staff"])("lets %s read slots, commit a booking and see the agenda without auto-linking patient email", async (role) => {
    const available = await times()(ctx.httpRequest(`booking-availability?date=${date}`, role));
    expect(available.status).toBe(200); expect(available.headers.get("Cache-Control")).toBe("private, no-store");
    const view = await available.json();
    expect(view).toMatchObject({ configured: true, date, timezone: "UTC" });
    expect(view.slots[0]).toMatchObject({ availability: "available" });
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
    const value = clinicInput(), response = await handler()(ctx.httpRequest("bookings", role, value));
    expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
    const { receipt } = await response.json();
    expect(receipt).toMatchObject({ status: "confirmed", durationMinutes: 20 });
    const [saved] = await ctx.database.db.select().from(appointments);
    expect(saved).toMatchObject({ id: receipt.id, source: "clinic", patientUserId: null, createdByStaffId: role === "admin" ? ctx.adminId : ctx.staffId });
    expect(saved.contactCiphertext).not.toContain(adminEmail);
    const agenda = await ctx.doctorService().view(ctx.credentials[role], date);
    expect(agenda.appointments[0]).toMatchObject({ id: receipt.id, canCancel: true, contact: { name: value.name, email: adminEmail, phone: "+919876543210" } });
    const patientList = await createPatientAppointmentsService(ctx.database.db, ctx.identity.patientAccess, ctx.clock).view(ctx.credentials.patient);
    expect(JSON.stringify(patientList)).not.toContain(receipt.id);
    const updated = await (await times()(ctx.httpRequest(`booking-availability?date=${date}`, role))).json();
    expect(updated.slots.find((slot: { startsAt: string }) => slot.startsAt === receipt.startsAt).availability).toBe("unavailable");
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("returns a single receipt across concurrent HTTP retries, with actor-scoped keys", async () => {
    const value = clinicInput();
    const responses = await Promise.all(Array.from({ length: 4 }, () => handler()(ctx.httpRequest("bookings", "staff", value))));
    for (const response of responses) expect(response.status).toBe(200);
    const receipts = await Promise.all(responses.map(async (r) => (await r.json()).receipt));
    expect(new Set(receipts.map((r) => r.id)).size).toBe(1);
    const next = await handler()(ctx.httpRequest("bookings", "admin", { ...value, startsAt: `${date}T09:20:00Z` }));
    expect(next.status).toBe(200); expect((await next.json()).receipt.id).not.toBe(receipts[0].id);
    const conflict = await handler()(ctx.httpRequest("bookings", "staff", { ...value, name: "Changed" }));
    expect(conflict.status).toBe(409); expect((await conflict.json()).code).toBe("REQUEST_KEY_CONFLICT");
    expect(await ctx.counts()).toEqual([2, 2, 2, 2]);
  });
  it("serializes competing patient and receptionist HTTP bookings", async () => {
    const results = await Promise.all([handler()(ctx.httpRequest("bookings", "staff", clinicInput())), ctx.bookingHandler()(ctx.httpRequest("bookings", "patient", input()))]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it.each(["anonymous", "patient", "other"])("denies %s boundary on slots, booking and agenda", async (role) => {
    expect((await times()(ctx.httpRequest(`booking-availability?date=${date}`, role))).status).toBe(401);
    expect((await handler()(ctx.httpRequest("bookings", role, clinicInput()))).status).toBe(401);
    expect((await ctx.doctorHandler()(ctx.httpRequest(`appointments?date=${date}`, role))).status).toBe(401);
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it.each(["disabled", "revoked", "expired"])("denies %s staff even on a receipt replay", async (state) => {
    const value = clinicInput(); expect((await handler()(ctx.httpRequest("bookings", "staff", value))).status).toBe(200);
    if (state === "disabled") await ctx.database.db.update(staffAccess).set({ active: false }).where(eq(staffAccess.userId, ctx.staffId));
    if (state === "revoked") await ctx.database.db.delete(staffSession).where(eq(staffSession.userId, ctx.staffId));
    if (state === "expired") await ctx.database.db.update(staffSession).set({ expiresAt: new Date(0) }).where(eq(staffSession.userId, ctx.staffId));
    for (const response of [await times()(ctx.httpRequest(`booking-availability?date=${date}`, "staff")), await handler()(ctx.httpRequest("bookings", "staff", value)), await ctx.doctorHandler()(ctx.httpRequest(`appointments?date=${date}`, "staff"))])
      expect([401, 403]).toContain(response.status);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });
  it("allows staff cancellation of clinic bookings while keeping settings and availability editing admin-only", async () => {
    const { receipt } = await (await handler()(ctx.httpRequest("bookings", "staff", clinicInput()))).json();
    expect((await ctx.doctorHandler()(ctx.httpRequest("appointments", "staff", { appointmentId: receipt.id, reason: "Patient requested cancellation" }))).status).toBe(200);
    await expect(ctx.clinic.save(ctx.credentials.staff, configuration())).rejects.toMatchObject({ statusCode: 403 });
    await expect(ctx.schedule.addBreak(ctx.credentials.staff, { date, start: "10:00", end: "10:20" })).rejects.toMatchObject({ statusCode: 403 });
    expect((await ctx.doctorService().view(ctx.credentials.staff, date)).appointments[0].canCancel).toBe(false);
    expect(await ctx.counts()).toEqual([1, 0, 2, 1]);
  });
  it("rejects forged origins and fields, malformed JSON and wrong methods", async () => {
    for (const origin of [null, "https://forged.example"]) expect((await handler()(ctx.httpRequest("bookings", "staff", clinicInput(), origin))).status).toBe(403);
    for (const extra of [{ patientUserId: ctx.patientId }, { role: "admin" }, { durationMinutes: 60 }, { whatsappConsent: true }, { createdByStaffId: ctx.adminId }])
      expect((await handler()(ctx.httpRequest("bookings", "staff", { ...clinicInput(), ...extra }))).status).toBe(400);
    const malformed = new Request(`${baseURL}/api/admin/bookings`, { method: "POST", headers: new Headers({ ...Object.fromEntries(ctx.credentials.staff), origin: baseURL, "content-type": "application/json" }), body: "{" });
    expect((await handler()(malformed)).status).toBe(400);
    expect((await handler()(ctx.httpRequest("bookings", "staff"))).status).toBe(405);
    expect((await times()(ctx.httpRequest("booking-availability", "staff", {}))).status).toBe(405);
    expect((await times()(ctx.httpRequest("booking-availability?date=bad", "staff"))).status).toBe(400);
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });
  it.each([false, true])("rolls back the entire clinic confirmation on receipt failure (deferred=%s)", async (deferred) => {
    await ctx.database.db.execute(sql`CREATE FUNCTION reject_clinic_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private clinic receipt'; END $$`);
    await ctx.database.db.execute(sql.raw(`CREATE ${deferred ? "CONSTRAINT" : ""} TRIGGER reject_clinic_receipt ${deferred ? "AFTER" : "BEFORE"} INSERT ON booking_requests ${deferred ? "DEFERRABLE INITIALLY DEFERRED" : ""} FOR EACH ROW EXECUTE FUNCTION reject_clinic_receipt()`));
    const value = clinicInput();
    try {
      const response = await handler()(ctx.httpRequest("bookings", "staff", value));
      expect(response.status).toBe(503); expect(await response.text()).not.toContain("private clinic receipt");
      expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
    } finally { await ctx.database.db.execute(sql`DROP TRIGGER reject_clinic_receipt ON booking_requests`); await ctx.database.db.execute(sql`DROP FUNCTION reject_clinic_receipt()`); }
    expect((await handler()(ctx.httpRequest("bookings", "staff", value))).status).toBe(200);
  });
  it("records no consent or notification job for a staff-created booking", async () => {
    const integrated = createBookingService(ctx.database.db, { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.protection, ctx.clock, whatsappBookingEvents);
    const integratedHandler = createClinicBookingHandler(() => integrated, () => baseURL);
    const response = await integratedHandler(ctx.httpRequest("bookings", "staff", clinicInput()));
    expect(response.status).toBe(200);
    const { receipt } = await response.json();
    expect(await ctx.database.db.select().from(whatsappConsents).where(eq(whatsappConsents.appointmentId, receipt.id))).toMatchObject([{ consented: false }]);
    expect(await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, receipt.id))).toEqual([]);
  });
  it("returns setup/empty availability and redacts configuration failures", async () => {
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "closed" });
    expect(await (await times()(ctx.httpRequest(`booking-availability?date=${date}`, "staff"))).json()).toMatchObject({ configured: true, closed: true, slots: [] });
    const broken = createClinicBookingHandler(() => { throw new Error("private key value"); }, () => baseURL);
    const response = await broken(ctx.httpRequest("bookings", "staff", clinicInput()));
    expect(response.status).toBe(503); expect(await response.text()).not.toContain("private key");
    await ctx.database.db.delete(clinicSettings);
    expect(await (await times()(ctx.httpRequest("booking-availability", "staff"))).json()).toMatchObject({ configured: false, slots: [] });
  });
});
