import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, expect, inject } from "vitest";
import { createDatabase } from "@/db/connection";
import { patientSession, patientUser, patientWhatsappIdentities, staffAccess, staffSession, staffUser, whatsappLoginChallenges } from "@/db/schema/auth";
import { appointments, bookingAudit, bookingRequests } from "@/db/schema/booking";
import { clinicSettings } from "@/db/schema/clinic";
import { whatsappPatientLinks } from "@/db/schema/notifications";
import { reservations } from "@/db/schema/scheduling";
import { createPatientBookingAccess } from "@/modules/booking/access";
import { createContactProtection } from "@/modules/booking/contact-protection";
import { createDoctorAppointmentsService } from "@/modules/booking/doctor-appointments";
import { createDoctorAppointmentsHandler } from "@/modules/booking/doctor-http";
import { createHostedBookingService } from "@/modules/booking/hosted";
import { createHostedAvailabilityHandler, createPatientBookingHandler } from "@/modules/booking/hosted-http";
import { createPatientCancellationService } from "@/modules/booking/patient-cancellation";
import { createPatientCancellationHandler } from "@/modules/booking/patient-cancellation-http";
import { createBookingService } from "@/modules/booking/service";
import { emptyConfiguration } from "@/modules/clinic/configuration";
import { createClinicService } from "@/modules/clinic/service";
import { bootstrapAdmin } from "@/modules/identity/admin-pin";
import { createIdentity } from "@/modules/identity/create-auth";
import { createSchedulingService } from "@/modules/scheduling/service";
import { unconfiguredMailer } from "@/platform/mail";

export const baseURL = "http://localhost:3000";
export const date = "2026-11-10";
export const adminEmail = "doctor@example.test";
export const staffEmail = "staff@example.test";

export function configuration() {
  const config = { ...emptyConfiguration(), clinicName: "Booking Test", doctorName: "Synthetic Doctor", timezone: "UTC", minLeadMinutes: 0 };
  config.weeklyHours.forEach((day) => { day.intervals = [{ start: "09:00", end: "12:00" }]; });
  return config;
}

export function input(startsAt = `${date}T09:00:00Z`, requestId: string = randomUUID()) {
  return { requestId, startsAt, name: "Synthetic Patient", phone: "+91 98765 43210" };
}

export function clinicInput(startsAt?: string, requestId?: string) {
  return { ...input(startsAt, requestId), email: adminEmail };
}

export function doctorInput(appointmentId: string, blockOriginalTime = false) {
  return { appointmentId, reason: "Doctor unavailable", rebookingInstruction: "Please book another available time.", blockOriginalTime };
}

export function cookies(response: Response) {
  expect(response.status).toBe(200);
  return new Headers({ cookie: response.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; "), "x-user-role": "admin" });
}

export function setupBookingIntegration(databaseName: string) {
  const protectionKey = randomBytes(32).toString("base64");
  const protection = createContactProtection(protectionKey);
  let database: ReturnType<typeof createDatabase>;
  let identity: ReturnType<typeof createIdentity>;
  let service: ReturnType<typeof createBookingService>;
  let clinic: ReturnType<typeof createClinicService>;
  let schedule: ReturnType<typeof createSchedulingService>;
  let now = new Date("2026-11-09T08:00:00Z");
  let adminId = "";
  let staffId = "";
  let patientId = "";
  let otherPatientId = "";
  let originalAdminPinHash = "";
  let originalPatientSessions: (typeof patientSession.$inferSelect)[] = [];
  let originalStaffSessions: (typeof staffSession.$inferSelect)[] = [];
  const credentials: Record<string, Headers> = { anonymous: new Headers() };
  const clock = () => now;

  beforeAll(async () => {
    const url = new URL(inject("databaseUrl"));
    const client = new Client({ connectionString: url.toString() });
    try {
      await client.connect();
      await client.query(`CREATE DATABASE ${databaseName}`);
    } finally {
      await client.end();
    }
    url.pathname = `/${databaseName}`;
    database = createDatabase(url.toString());
    await migrate(database.db, { migrationsFolder: "./drizzle" });
    const staffSecret = `${databaseName}-staff-${"b".repeat(48)}`;
    await bootstrapAdmin(database.db, { email: adminEmail, name: "Synthetic Doctor", pin: "4821", staffSecret });
    adminId = (await database.db.select().from(staffAccess).where(eq(staffAccess.role, "admin")))[0].userId;
    originalAdminPinHash = (await database.db.select().from(staffAccess).where(eq(staffAccess.userId, adminId)))[0].adminPinHash!;
    staffId = randomUUID();
    patientId = randomUUID();
    otherPatientId = randomUUID();
    await database.db.insert(staffUser).values({ id: staffId, name: "Synthetic Staff", email: staffEmail });
    await database.db.insert(staffAccess).values({ userId: staffId, role: "staff" });
    await database.db.insert(patientUser).values([
      { id: patientId, name: "Same-email Patient", email: adminEmail },
      { id: otherPatientId, name: "Other Patient", email: "other@example.test" },
    ]);
    identity = createIdentity({
      db: database.db,
      baseURL,
      testMode: true,
      staffSecret,
      patientSecret: `${databaseName}-patient-${"a".repeat(48)}`,
      mailer: unconfiguredMailer,
    });
    credentials.admin = cookies(await identity.staff.api.signInAdminPin({ body: { email: adminEmail, pin: "0000" }, asResponse: true }));
    for (const [role, email, boundary] of [["staff", staffEmail, "staff"], ["patient", adminEmail, "patient"], ["other", "other@example.test", "patient"]] as const) {
      await identity[boundary].api.sendVerificationOTP({ body: { email, type: "sign-in" } });
      credentials[role] = cookies(await identity[boundary].api.signInEmailOTP({ body: { email, otp: "0000" }, asResponse: true }));
    }
    originalPatientSessions = await database.db.select().from(patientSession);
    originalStaffSessions = await database.db.select().from(staffSession);
    clinic = createClinicService(database.db, identity.access, clock);
    schedule = createSchedulingService(database.db, identity.access, clock);
    service = createBookingService(database.db, { ...identity.access, requirePatientAccess: createPatientBookingAccess(identity.patient) }, protection, clock);
  });

  beforeEach(async () => {
    now = new Date("2026-11-09T08:00:00Z");
    await database.db.delete(bookingRequests);
    await database.db.delete(bookingAudit);
    await database.db.delete(appointments);
    await database.db.delete(clinicSettings);
    await database.db.delete(whatsappLoginChallenges);
    await database.db.delete(patientWhatsappIdentities);
    await database.db.delete(whatsappPatientLinks);
    await database.db.delete(patientSession);
    await database.db.insert(patientSession).values(originalPatientSessions);
    await database.db.delete(staffSession);
    await database.db.insert(staffSession).values(originalStaffSessions);
    await database.db.update(staffAccess).set({ active: true });
    await database.db.update(staffAccess).set({ role: "admin", adminPinHash: originalAdminPinHash }).where(eq(staffAccess.userId, adminId));
    await database.db.update(patientUser).set({ emailVerified: true });
    await clinic.save(credentials.admin, configuration());
  });

  afterAll(async () => {
    await database?.pool.end();
  });

  function httpRequest(path: string, role = "patient", body?: unknown, origin: string | null = baseURL, method = body === undefined ? "GET" : "POST") {
    const headers = new Headers(credentials[role]);
    if (origin !== null) headers.set("origin", origin);
    headers.set("content-type", "application/json");
    return new Request(`${baseURL}/api/patient/${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }

  async function counts() {
    const tables = [appointments, reservations, bookingAudit, bookingRequests];
    return Promise.all(tables.map(async (table) => (await database.db.select({ count: sql<number>`count(*)::int` }).from(table))[0].count));
  }

  const cancellationService = () => createPatientCancellationService(database.db, identity.patientAccess, clock);
  const doctorService = () => createDoctorAppointmentsService(database.db, identity.access, () => protection, clock);

  return {
    protectionKey,
    protection,
    credentials,
    clock,
    get database() { return database; },
    get identity() { return identity; },
    get service() { return service; },
    get clinic() { return clinic; },
    get schedule() { return schedule; },
    get now() { return now; },
    set now(value: Date) { now = value; },
    get adminId() { return adminId; },
    get staffId() { return staffId; },
    get patientId() { return patientId; },
    get otherPatientId() { return otherPatientId; },
    httpRequest,
    counts,
    bookingHandler: () => createPatientBookingHandler(() => service, () => baseURL),
    availabilityHandler: () => createHostedAvailabilityHandler(() => createHostedBookingService(database.db, identity.patientAccess, clock)),
    cancellationService,
    cancellationHandler: () => createPatientCancellationHandler(cancellationService, () => baseURL),
    doctorService,
    doctorHandler: () => createDoctorAppointmentsHandler(doctorService, () => baseURL),
  };
}
