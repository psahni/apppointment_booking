import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { appointments } from "@/db/schema/booking";
import { notifications, whatsappConsents } from "@/db/schema/notifications";
import { createPatientBookingAccess } from "@/modules/booking/access";
import { createDoctorAppointmentsService } from "@/modules/booking/doctor-appointments";
import { createPatientBookingHandler } from "@/modules/booking/hosted-http";
import { createPatientAppointmentsService } from "@/modules/booking/patient-appointments";
import { createPatientCancellationService } from "@/modules/booking/patient-cancellation";
import { createBookingService } from "@/modules/booking/service";
import { createWhatsAppConsentHandler } from "@/modules/notifications/consent";
import { createEmailDelivery, createWhatsAppDelivery } from "@/modules/notifications/delivery";
import { createPostBookingWhatsApp, runDueNotifications } from "@/modules/notifications/dispatch";
import type { EmailSender } from "@/modules/notifications/email-provider";
import {
  emailBookingEvents,
  emailCancellationEvents,
  reminderBookingEvents,
  reminderLifecycleEvents,
  whatsappBookingEvents,
  whatsappCancellationEvents,
} from "@/modules/notifications/events";
import type { SendResult } from "@/modules/notifications/meta";
import { adminEmail, baseURL, clinicInput, date, doctorInput, input, setupBookingIntegration } from "./booking-fixtures";

const ctx = setupBookingIntegration("notifications_test");

describe("WhatsApp Phase 1", () => {
  const enabledService = () => createBookingService(ctx.database.db, { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.protection, ctx.clock, whatsappBookingEvents);
  const withdrawalHandler = () => createWhatsAppConsentHandler(ctx.database.db, ctx.identity.patientAccess, () => baseURL);
  const jobs = () => ctx.database.db.select().from(notifications);
  const directEnv = { WHATSAPP_ENABLED: "true", WHATSAPP_ACCESS_TOKEN: "synthetic-token", WHATSAPP_API_VERSION: "v25.0", WHATSAPP_TEST_PHONE_NUMBER_ID: "123456", WHATSAPP_TEST_RECIPIENT: "+919876543210", WHATSAPP_TEMPLATE_NAME: "hello_world", WHATSAPP_TEMPLATE_LANGUAGE: "en_US" };
  it("stores channel-specific notification state in the single shared table", async () => {
    const rows = await ctx.database.db.execute(sql`SELECT to_regclass('public.notifications') AS shared, to_regclass('public.whatsapp_notifications') AS whatsapp, to_regclass('public.email_notifications') AS email, to_regclass('public.whatsapp_attempts') AS whatsapp_attempts, to_regclass('public.email_attempts') AS email_attempts`);
    expect(rows.rows[0]).toEqual({ shared: "notifications", whatsapp: null, email: null, whatsapp_attempts: null, email_attempts: null });
  });
  it("sends the committed request appointment only, once across concurrent request and worker dispatch", async () => {
    await enabledService().bookPatient(ctx.credentials.other, { ...input(`${date}T09:20:00Z`), whatsappConsent: true });
    const report = vi.fn();
    const send = vi.fn(async (): Promise<SendResult> => {
      expect(await ctx.counts()).toEqual([2, 2, 2, 2]);
      return { status: "accepted", apiMessageId: "wamid.request" };
    });
    const after = createPostBookingWhatsApp(() => ctx.database.db, directEnv, () => ({ send }), report, ctx.clock);
    const handler = createPatientBookingHandler(enabledService, () => baseURL, after);
    const value = { ...input(), whatsappConsent: true };
    const first = await handler(ctx.httpRequest("bookings", "patient", value));
    expect(first.status).toBe(200); const { receipt } = await first.json();
    expect(send).toHaveBeenCalledTimes(1); expect(report).not.toHaveBeenCalled();
    const selected = (await jobs()).find((j) => j.appointmentId === receipt.id)!;
    expect(selected).toMatchObject({ status: "accepted", attempts: 1, providerReference: "wamid.request" });
    expect((await jobs()).find((j) => j.appointmentId !== receipt.id)).toMatchObject({ status: "pending", attempts: 0 });
    await Promise.all([handler(ctx.httpRequest("bookings", "patient", value)), handler(ctx.httpRequest("bookings", "patient", value)), createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock, report).sendForAppointment(receipt.id)]);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("allows the fixed test sender in Vercel Preview production runtime", async () => {
    const send = vi.fn(async (): Promise<SendResult> => ({ status: "accepted", apiMessageId: "wamid.preview" }));
    const report = vi.fn();
    const after = createPostBookingWhatsApp(() => ctx.database.db, { ...directEnv, NODE_ENV: "production", VERCEL_ENV: "preview" }, () => ({ send }), report, ctx.clock);
    const handler = createPatientBookingHandler(enabledService, () => baseURL, after);
    const response = await handler(ctx.httpRequest("bookings", "patient", { ...input(), whatsappConsent: true }));
    const { receipt } = await response.json();
    expect(response.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await jobs()).find((job) => job.appointmentId === receipt.id)).toMatchObject({ status: "accepted", providerReference: "wamid.preview" });
    expect(report).not.toHaveBeenCalled();
  });
  it("records a blocked Vercel Production configuration as a safe definite failure", async () => {
    const send = vi.fn(), report = vi.fn();
    const after = createPostBookingWhatsApp(() => ctx.database.db, { ...directEnv, NODE_ENV: "production", VERCEL_ENV: "production" }, () => ({ send }), report, ctx.clock);
    const handler = createPatientBookingHandler(enabledService, () => baseURL, after);
    const response = await handler(ctx.httpRequest("bookings", "patient", { ...input(), whatsappConsent: true }));
    const { receipt } = await response.json();
    expect(response.status).toBe(200);
    expect(send).not.toHaveBeenCalled();
    expect((await jobs()).find((job) => job.appointmentId === receipt.id)).toMatchObject({ status: "failed", attempts: 0, errorCode: "WHATSAPP_CONFIGURATION_INVALID" });
    expect(report).toHaveBeenCalledWith({ appointmentId: receipt.id, status: "failed", code: "WHATSAPP_CONFIGURATION_INVALID" });
  });
  it("shares the active send claim across the request, its retry and a worker", async () => {
    let started!: () => void, release!: () => void;
    const sending = new Promise<void>((resolve) => { started = resolve; });
    const finish = new Promise<void>((resolve) => { release = resolve; });
    const send = vi.fn(async (): Promise<SendResult> => { started(); await finish; return { status: "accepted", apiMessageId: "wamid.concurrent" }; });
    const report = vi.fn();
    const after = createPostBookingWhatsApp(() => ctx.database.db, directEnv, () => ({ send }), report, ctx.clock);
    const handler = createPatientBookingHandler(enabledService, () => baseURL, after), value = { ...input(), whatsappConsent: true };
    const first = handler(ctx.httpRequest("bookings", "patient", value));
    try {
      await sending;
      expect((await handler(ctx.httpRequest("bookings", "patient", value))).status).toBe(200);
      expect(await createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock, report).runOnce()).toBe(false);
      expect(send).toHaveBeenCalledTimes(1);
    } finally { release(); }
    expect((await first).status).toBe(200);
  });
  it("returns success after an accepted send even when result persistence fails", async () => {
    await ctx.database.db.execute(sql`CREATE FUNCTION reject_whatsapp_result() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status = 'accepted' THEN RAISE EXCEPTION 'private result failure'; END IF; RETURN NEW; END $$`);
    await ctx.database.db.execute(sql`CREATE TRIGGER reject_whatsapp_result BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION reject_whatsapp_result()`);
    const send = vi.fn(async (): Promise<SendResult> => ({ status: "accepted", apiMessageId: "wamid.unpersisted" })), report = vi.fn();
    const after = createPostBookingWhatsApp(() => ctx.database.db, directEnv, () => ({ send }), report, ctx.clock);
    const handler = createPatientBookingHandler(enabledService, () => baseURL, after), value = { ...input(), whatsappConsent: true };
    try {
      const response = await handler(ctx.httpRequest("bookings", "patient", value));
      expect(response.status).toBe(200); expect((await response.json()).receipt.status).toBe("confirmed");
      expect((await jobs())[0]).toMatchObject({ status: "sending", attempts: 1 });
      expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: "REQUEST_DELIVERY_FAILED" }));
      expect(JSON.stringify(report.mock.calls)).not.toContain("private result failure");
      expect((await handler(ctx.httpRequest("bookings", "patient", value))).status).toBe(200);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      await ctx.database.db.execute(sql`DROP TRIGGER reject_whatsapp_result ON notifications`);
      await ctx.database.db.execute(sql`DROP FUNCTION reject_whatsapp_result()`);
    }
  });
  it.each(["failed", "uncertain", "throw"])("keeps booking successful when direct delivery is %s", async (outcome) => {
    const report = vi.fn();
    const send = vi.fn(async (): Promise<SendResult> => {
      if (outcome === "throw") throw new Error("private provider token");
      return outcome === "failed" ? { status: "failed", errorCode: "META_130429", retryable: true } : { status: "uncertain", errorCode: "NETWORK_OR_TIMEOUT" };
    });
    const after = createPostBookingWhatsApp(() => ctx.database.db, directEnv, () => ({ send }), report, ctx.clock);
    const handler = createPatientBookingHandler(enabledService, () => baseURL, after), value = { ...input(), whatsappConsent: true };
    const response = await handler(ctx.httpRequest("bookings", "patient", value));
    expect(response.status).toBe(200); expect((await response.json()).receipt.status).toBe("confirmed");
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
    expect((await jobs())[0]).toMatchObject({ status: outcome === "failed" ? "failed" : "uncertain", attempts: 1 });
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ status: outcome === "failed" ? "failed" : "uncertain" }));
    expect(JSON.stringify(report.mock.calls)).not.toContain("private provider token");
    expect((await handler(ctx.httpRequest("bookings", "patient", value))).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("preserves a booked receipt on notification database failure and skips failed/no-consent bookings", async () => {
    const report = vi.fn(), send = vi.fn(async (): Promise<SendResult> => ({ status: "accepted", apiMessageId: "wamid.request" }));
    const failedDb = createPostBookingWhatsApp(() => { throw new Error("private database secret"); }, directEnv, () => ({ send }), report, ctx.clock);
    const handler = createPatientBookingHandler(enabledService, () => baseURL, failedDb);
    const response = await handler(ctx.httpRequest("bookings", "patient", { ...input(), whatsappConsent: true }));
    expect(response.status).toBe(200); expect((await response.json()).receipt.status).toBe("confirmed");
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: "REQUEST_DELIVERY_FAILED" }));
    expect(send).not.toHaveBeenCalled(); expect(JSON.stringify(report.mock.calls)).not.toContain("private database secret");
    const after = createPostBookingWhatsApp(() => ctx.database.db, directEnv, () => ({ send }), report, ctx.clock);
    const directHandler = createPatientBookingHandler(enabledService, () => baseURL, after);
    expect((await directHandler(ctx.httpRequest("bookings", "other", input(`${date}T09:20:00Z`)))).status).toBe(200);
    expect((await directHandler(ctx.httpRequest("bookings", "other", { ...input(`${date}T22:00:00Z`), whatsappConsent: true }))).status).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });
  it("stores both consent choices, queues only opt-in and preserves consent on receipt replay", async () => {
    const booking = enabledService(), value = { ...input(), whatsappConsent: true };
    const results = await Promise.all([booking.bookPatient(ctx.credentials.patient, value), booking.bookPatient(ctx.credentials.patient, value)]);
    expect(results[0]).toEqual(results[1]);
    await expect(booking.bookPatient(ctx.credentials.patient, { ...value, whatsappConsent: false })).rejects.toMatchObject({ code: "REQUEST_KEY_CONFLICT" });
    await booking.bookPatient(ctx.credentials.other, input(`${date}T09:20:00Z`));
    expect(await ctx.database.db.select().from(whatsappConsents)).toEqual(expect.arrayContaining([
      expect.objectContaining({ appointmentId: results[0].id, consented: true, recordedAt: ctx.now, withdrawn: false, withdrawnAt: null }),
      expect.objectContaining({ consented: false, recordedAt: ctx.now, withdrawn: false }),
    ]));
    expect(await jobs()).toHaveLength(1);
    await expect(ctx.database.db.insert(notifications).values({ channel: "whatsapp", appointmentId: results[0].id })).rejects.toThrow();
  });
  it.each([false, true])("rolls back jobs, consent and booking on failure (deferred=%s)", async (deferred) => {
    await ctx.database.db.execute(sql`CREATE FUNCTION reject_whatsapp_job() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$`);
    await ctx.database.db.execute(sql.raw(deferred
      ? "CREATE CONSTRAINT TRIGGER reject_whatsapp_job AFTER INSERT ON notifications DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_whatsapp_job()"
      : "CREATE TRIGGER reject_whatsapp_job BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION reject_whatsapp_job()"));
    const value = { ...input(), whatsappConsent: true };
    try {
      await expect(enabledService().bookPatient(ctx.credentials.patient, value)).rejects.toThrow();
      expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
      expect(await jobs()).toHaveLength(0); expect(await ctx.database.db.select().from(whatsappConsents)).toHaveLength(0);
    } finally {
      await ctx.database.db.execute(sql`DROP TRIGGER reject_whatsapp_job ON notifications`);
      await ctx.database.db.execute(sql`DROP FUNCTION reject_whatsapp_job()`);
    }
    await enabledService().bookPatient(ctx.credentials.patient, value);
    expect(await jobs()).toHaveLength(1);
  });
  it("rejects stale bookings without jobs and checks consent types", async () => {
    await expect(enabledService().bookPatient(ctx.credentials.patient, { ...input("2026-11-10T22:00:00Z"), whatsappConsent: true })).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
    await expect(enabledService().bookPatient(ctx.credentials.patient, { ...input(), whatsappConsent: "true" })).rejects.toThrow();
    expect(await jobs()).toHaveLength(0);
  });
  it("sends only committed work once across workers and records API acceptance", async () => {
    const receipt = await enabledService().bookPatient(ctx.credentials.patient, { ...input(), whatsappConsent: true });
    const send = vi.fn(async () => {
      // A separate pool connection sees the appointment only after COMMIT.
      expect(await ctx.database.db.select().from(appointments).where(eq(appointments.id, receipt.id))).toHaveLength(1);
      return { status: "accepted" as const, apiMessageId: "wamid.synthetic" };
    });
    await Promise.all([createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock).runOnce(), createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock).runOnce()]);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await jobs())[0]).toMatchObject({ status: "accepted", attempts: 1, providerReference: "wamid.synthetic", sentAt: ctx.now, errorCode: null });
    expect(await createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock).runOnce()).toBe(false);
  });
  it("withdraws only owned consent, preserves timestamps on retry and suppresses queued work", async () => {
    const booking = enabledService(), value = { ...input(), whatsappConsent: true };
    const receipt = await booking.bookPatient(ctx.credentials.patient, value);
    const body = { appointmentId: receipt.id };
    for (const role of ["anonymous", "admin", "other"]) expect((await withdrawalHandler()(ctx.httpRequest("whatsapp/withdraw", role, body))).status).toBe(role === "other" ? 404 : 401);
    expect((await withdrawalHandler()(ctx.httpRequest("whatsapp/withdraw", "patient", body, "https://forged.test"))).status).toBe(403);
    expect((await withdrawalHandler()(ctx.httpRequest("whatsapp/withdraw", "patient", { ...body, patientUserId: ctx.otherPatientId }))).status).toBe(400);
    expect((await withdrawalHandler()(ctx.httpRequest("whatsapp/withdraw", "patient", { appointmentId: randomUUID() }))).status).toBe(404);
    const response = await withdrawalHandler()(ctx.httpRequest("whatsapp/withdraw", "patient", body));
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toContain("no-store");
    const [consent] = await ctx.database.db.select().from(whatsappConsents);
    expect(consent.withdrawn).toBe(true); expect(consent.withdrawnAt).toBeInstanceOf(Date);
    await withdrawalHandler()(ctx.httpRequest("whatsapp/withdraw", "patient", body));
    expect((await ctx.database.db.select().from(whatsappConsents))[0]).toEqual(consent);
    await booking.bookPatient(ctx.credentials.patient, value);
    expect((await ctx.database.db.select().from(whatsappConsents))[0]).toEqual(consent);
    expect((await createPatientAppointmentsService(ctx.database.db, ctx.identity.patientAccess).list(ctx.credentials.patient))[0].whatsappConsentActive).toBe(false);
    const send = vi.fn(); await createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock).runOnce();
    expect(send).not.toHaveBeenCalled(); expect((await jobs())[0].status).toBe("suppressed");
  });
  it.each(["cancelled", "past", "withdrawn"])("suppresses %s notifications at dispatch", async (reason) => {
    const receipt = await enabledService().bookPatient(ctx.credentials.patient, { ...input(), whatsappConsent: true });
    if (reason === "cancelled") await ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: receipt.id });
    if (reason === "past") ctx.now = new Date(receipt.startsAt);
    if (reason === "withdrawn") await ctx.database.db.update(whatsappConsents).set({ withdrawn: true, withdrawnAt: ctx.now });
    const send = vi.fn(); await createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock).runOnce();
    expect(send).not.toHaveBeenCalled(); expect((await jobs())[0]).toMatchObject({ status: "suppressed", attempts: 0 });
  });
  it("bounds definite rate-limit retries and logs each attempt", async () => {
    await enabledService().bookPatient(ctx.credentials.patient, { ...input(), whatsappConsent: true });
    const send = vi.fn(async () => ({ status: "failed" as const, errorCode: "META_130429", retryable: true }));
    const worker = createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock);
    for (let i = 1; i <= 3; i++) {
      await worker.runOnce();
      expect((await jobs())[0]).toMatchObject({ attempts: i, status: i < 3 ? "pending" : "failed" });
      expect(await worker.runOnce()).toBe(false);
      ctx.now = new Date(ctx.now.getTime() + i * 60_000);
    }
    expect(send).toHaveBeenCalledTimes(3);
  });
  it("records uncertain outcomes and never retries them automatically", async () => {
    await enabledService().bookPatient(ctx.credentials.patient, { ...input(), whatsappConsent: true });
    const send = vi.fn(async () => { throw new Error("private access token"); });
    const worker = createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock);
    await worker.runOnce(); expect(await worker.runOnce()).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await jobs())[0]).toMatchObject({ status: "uncertain", errorCode: "SENDER_INTERRUPTED" });
  });
  it("reconciles a late accepted result from the same interrupted attempt without resending", async () => {
    await enabledService().bookPatient(ctx.credentials.patient, { ...input(), whatsappConsent: true });
    const send = vi.fn(async () => {
      ctx.now = new Date(ctx.now.getTime() + 61_000);
      const otherSend = vi.fn();
      expect(await createWhatsAppDelivery(ctx.database.db, { send: otherSend }, ctx.clock).runOnce()).toBe(false);
      expect(otherSend).not.toHaveBeenCalled();
      expect((await jobs())[0].status).toBe("uncertain");
      return { status: "accepted" as const, apiMessageId: "wamid.late" };
    });
    await createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock).runOnce();
    expect(send).toHaveBeenCalledTimes(1);
    expect((await jobs())[0]).toMatchObject({ status: "accepted", attempts: 1, providerReference: "wamid.late" });
  });
  it("preserves pre-integration receipt replay without adding consent or notifications", async () => {
    const value = input(), original = await ctx.service.bookPatient(ctx.credentials.patient, value);
    expect(await enabledService().bookPatient(ctx.credentials.patient, { ...value, whatsappConsent: false })).toEqual(original);
    expect(await jobs()).toHaveLength(0);
    expect(await ctx.database.db.select().from(whatsappConsents)).toHaveLength(0);
  });
  it("marks interrupted sends uncertain after restart without resending", async () => {
    await enabledService().bookPatient(ctx.credentials.patient, { ...input(), whatsappConsent: true });
    await ctx.database.db.update(notifications).set({ status: "sending", attempts: 1, updatedAt: new Date(ctx.now.getTime() - 60_001) });
    const send = vi.fn(); await createWhatsAppDelivery(ctx.database.db, { send }, ctx.clock).runOnce();
    expect(send).not.toHaveBeenCalled();
    expect((await jobs())[0]).toMatchObject({ status: "uncertain", errorCode: "DELIVERY_INTERRUPTED" });
  });
});

describe("WhatsApp Phase 2 dynamic patient recipients", () => {
  const enabledService = () => createBookingService(ctx.database.db, { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.protection, ctx.clock, whatsappBookingEvents);
  const jobs = () => ctx.database.db.select().from(notifications);
  const dynamicEnv = () => ({
    WHATSAPP_ENABLED: "true",
    WHATSAPP_ACCESS_TOKEN: "synthetic-live-token",
    WHATSAPP_API_VERSION: "v25.0",
    WHATSAPP_PHONE_NUMBER_ID: "99887766",
    WHATSAPP_TEMPLATE_NAME: "appointment_confirmed",
    WHATSAPP_TEMPLATE_LANGUAGE: "en_US",
    WHATSAPP_TEMPLATE_MODE: "appointment",
    BOOKING_DATA_KEY: ctx.protectionKey,
  });

  it("routes consented production web bookings to the decrypted patient E.164 number via WHATSAPP_PHONE_NUMBER_ID", async () => {
    const report = vi.fn();
    let seenPhoneNumberId = "";
    const send = vi.fn(async (_visit, destination): Promise<SendResult> => {
      expect(destination).toMatchObject({ to: "+919876500111", event: "booking_created" });
      return { status: "accepted", apiMessageId: "wamid.dynamic.live" };
    });
    const after = createPostBookingWhatsApp(
      () => ctx.database.db,
      { ...dynamicEnv(), NODE_ENV: "production", VERCEL_ENV: "production" },
      (config) => { seenPhoneNumberId = config.phoneNumberId; return { send }; },
      report,
      ctx.clock,
    );
    const handler = createPatientBookingHandler(enabledService, () => baseURL, after);
    const response = await handler(ctx.httpRequest("bookings", "patient", { ...input(), phone: "+91 98765 00111", whatsappConsent: true }));
    expect(response.status).toBe(200);
    const { receipt } = await response.json();
    expect(seenPhoneNumberId).toBe("99887766");
    expect(send).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
    expect((await jobs()).find((job) => job.appointmentId === receipt.id)).toMatchObject({
      status: "accepted",
      attempts: 1,
      providerReference: "wamid.dynamic.live",
      errorCode: null,
    });
  });

  it("rejects non-E.164 phone numbers at booking time when WhatsApp consent is checked, and still handles legacy non-E.164 rows safely at dispatch", async () => {
    const report = vi.fn();
    const send = vi.fn();
    const after = createPostBookingWhatsApp(() => ctx.database.db, dynamicEnv(), () => ({ send }), report, ctx.clock);
    const handler = createPatientBookingHandler(enabledService, () => baseURL, after);

    // New booking without +countrycode + whatsappConsent=true is rejected upfront with 400.
    const rejected = await handler(ctx.httpRequest("bookings", "patient", { ...input(), phone: "9876543210", whatsappConsent: true }));
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: expect.stringContaining("country code") });
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
    expect(send).not.toHaveBeenCalled();

    // Defensive dispatch guard: a pre-existing appointment with a legacy non-E.164 phone stays confirmed and marks failed without calling Meta.
    const receipt = await enabledService().bookPatient(ctx.credentials.patient, { ...input(), phone: "+91 98765 00111", whatsappConsent: true });
    await ctx.database.db.update(appointments)
      .set({ contactCiphertext: ctx.protection.encrypt(receipt.id, { name: "Legacy Patient", email: adminEmail, phone: "9876543210" }) })
      .where(eq(appointments.id, receipt.id));
    await after(receipt);
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
    expect(send).not.toHaveBeenCalled();
    expect((await jobs()).find((job) => job.appointmentId === receipt.id)).toMatchObject({
      status: "failed",
      attempts: 1,
      errorCode: "INVALID_WHATSAPP_RECIPIENT",
    });
    expect(report).toHaveBeenCalledWith({ appointmentId: receipt.id, status: "failed", code: "INVALID_WHATSAPP_RECIPIENT" });
    expect(JSON.stringify(report.mock.calls)).not.toContain("9876543210");
  });

  it("uses WHATSAPP_TEST_RECIPIENT override in non-production dynamic mode and rejects it in production", async () => {
    const report = vi.fn();
    const send = vi.fn(async (_visit, destination): Promise<SendResult> => {
      // Non-production override routes to fixedRecipient without decrypting patient phone.
      expect(destination).toBeUndefined();
      return { status: "accepted", apiMessageId: "wamid.override" };
    });
    const previewAfter = createPostBookingWhatsApp(
      () => ctx.database.db,
      { ...dynamicEnv(), WHATSAPP_TEST_RECIPIENT: "+919876543210", NODE_ENV: "production", VERCEL_ENV: "preview" },
      () => ({ send }),
      report,
      ctx.clock,
    );
    const previewHandler = createPatientBookingHandler(enabledService, () => baseURL, previewAfter);
    const previewRes = await previewHandler(ctx.httpRequest("bookings", "patient", { ...input(), phone: "+91 91111 22222", whatsappConsent: true }));
    expect(previewRes.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);

    const prodSend = vi.fn();
    const prodAfter = createPostBookingWhatsApp(
      () => ctx.database.db,
      { ...dynamicEnv(), WHATSAPP_TEST_RECIPIENT: "+919876543210", NODE_ENV: "production", VERCEL_ENV: "production" },
      () => ({ send: prodSend }),
      report,
      ctx.clock,
    );
    const prodHandler = createPatientBookingHandler(enabledService, () => baseURL, prodAfter);
    const prodRes = await prodHandler(ctx.httpRequest("bookings", "other", { ...input(`${date}T09:20:00Z`), phone: "+91 91111 33333", whatsappConsent: true }));
    expect(prodRes.status).toBe(200);
    const { receipt: prodReceipt } = await prodRes.json();
    expect(prodSend).not.toHaveBeenCalled();
    expect((await jobs()).find((job) => job.appointmentId === prodReceipt.id)).toMatchObject({
      status: "failed",
      attempts: 0,
      errorCode: "WHATSAPP_CONFIGURATION_INVALID",
    });
    expect(JSON.stringify(report.mock.calls)).not.toContain("9876543210");
  });
});

describe("Resend appointment email outbox", () => {
  it("returns a safe actionable error for invalid Preview WhatsApp settings", async () => {
    const names = ["WHATSAPP_ENABLED", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_API_VERSION", "WHATSAPP_TEST_PHONE_NUMBER_ID", "WHATSAPP_TEST_RECIPIENT", "WHATSAPP_TEMPLATE_NAME", "WHATSAPP_TEMPLATE_LANGUAGE", "VERCEL_ENV", "NODE_ENV"] as const;
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    Reflect.set(process.env, "WHATSAPP_ENABLED", "true");
    Reflect.set(process.env, "VERCEL_ENV", "preview");
    Reflect.set(process.env, "NODE_ENV", "production");
    for (const name of names.slice(1, 7)) delete process.env[name];
    try {
      const doctor = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => ctx.protection, ctx.clock);
      await expect(doctor.retryNotification(ctx.credentials.staff, randomUUID(), "booking_created", "whatsapp"))
        .rejects.toMatchObject({ code: "NOTIFICATION_RETRY_UNAVAILABLE", message: expect.stringContaining("Check the Preview deployment and WHATSAPP_* settings") });
    } finally {
      for (const name of names) {
        if (previous[name] === undefined) delete process.env[name];
        else Reflect.set(process.env, name, previous[name]);
      }
    }
  });
  it("commits confirmation and staff cancellation jobs before mocked delivery and preserves cancellations on failure", async () => {
    const previous = process.env.EMAIL_DELIVERY_ON;
    process.env.EMAIL_DELIVERY_ON = "true";
    try {
      const booking = createBookingService(ctx.database.db, { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.protection, ctx.clock, emailBookingEvents);
      const confirmed = await booking.bookPatient(ctx.credentials.patient, input());
      let [confirmation] = await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, confirmed.id));
      expect(confirmation).toMatchObject({ event: "booking_created", status: "pending" });

      const emailSender: EmailSender = { send: vi.fn(async (message) => {
        if (message.subject.startsWith("Appointment confirmed")) {
          expect(message.to).toBe(adminEmail);
          expect(message.text).toContain("is confirmed");
          expect(message.idempotencyKey).toBe(`appointment-booking_created-${confirmed.id}`);
          return { status: "accepted" as const, providerMessageId: "email_confirmation_test" };
        }
        expect(message.text).toContain("Reason: Doctor unavailable");
        expect(message.text).toContain("Available times on the same day:");
        expect(message.text).toContain("These times are not reserved");
        return { status: "failed" as const, errorCode: "RESEND_REJECTED" };
      }) };
      const delivery = createEmailDelivery(ctx.database.db, emailSender, ctx.protection, baseURL, { EMAIL_DELIVERY_ON: "true" }, ctx.clock, vi.fn());
      expect(await delivery.sendForAppointmentEvent(confirmed.id, "booking_created")).toBe(true);
      [confirmation] = await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, confirmed.id));
      expect(confirmation).toMatchObject({ status: "accepted", providerReference: "email_confirmation_test", attempts: 1 });

      const clinicVisit = await booking.bookForClinic(ctx.credentials.admin, clinicInput(`${date}T09:20:00Z`));
      const doctor = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => ctx.protection, ctx.clock, emailCancellationEvents);
      await doctor.cancel(ctx.credentials.admin, doctorInput(clinicVisit.id));
      const [cancellation] = await ctx.database.db.select().from(notifications).where(and(eq(notifications.appointmentId, clinicVisit.id), eq(notifications.event, "appointment_cancelled")));
      expect(cancellation).toMatchObject({ event: "appointment_cancelled", status: "pending" });
      expect(cancellation.sameDaySlots).toContain("9:20 AM – 9:40 AM");
      expect(await delivery.sendForAppointmentEvent(clinicVisit.id, "appointment_cancelled")).toBe(true);
      const [failed] = await ctx.database.db.select().from(notifications).where(eq(notifications.id, cancellation.id));
      expect(failed).toMatchObject({ status: "failed", errorCode: "RESEND_REJECTED", attempts: 1 });
      expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, clinicVisit.id)))[0]).toMatchObject({ status: "cancelled", cancellationReason: "Doctor unavailable" });
      await expect(doctor.retryNotification(ctx.credentials.staff, clinicVisit.id, "appointment_cancelled", "email")).resolves.toEqual({ status: "pending", appointmentId: clinicVisit.id, event: "appointment_cancelled", channel: "email" });
      const [retried] = await ctx.database.db.select().from(notifications).where(eq(notifications.id, cancellation.id));
      expect(retried).toMatchObject({ status: "pending", attempts: 1 });
      await ctx.database.db.update(notifications).set({ status: "uncertain" }).where(eq(notifications.id, cancellation.id));
      await expect(doctor.retryNotification(ctx.credentials.staff, clinicVisit.id, "appointment_cancelled", "email")).rejects.toMatchObject({ code: "NOTIFICATION_RETRY_UNAVAILABLE" });
    } finally {
      if (previous === undefined) delete process.env.EMAIL_DELIVERY_ON;
      else process.env.EMAIL_DELIVERY_ON = previous;
    }
  });

  it("queues and delivers reschedule emails with old/new times, resets on re-reschedule, supports retry, and suppresses stale notices", async () => {
    const previous = process.env.EMAIL_DELIVERY_ON;
    try {
      const doctor = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => ctx.protection, ctx.clock, emailCancellationEvents);
      const visit = await ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:00:00Z`));

      // Disabled flag does not queue a reschedule email.
      process.env.EMAIL_DELIVERY_ON = "false";
      await doctor.reschedule(ctx.credentials.staff, { appointmentId: visit.id, startsAt: `${date}T09:20:00Z` });
      expect(await ctx.database.db.select().from(notifications).where(and(eq(notifications.appointmentId, visit.id), eq(notifications.event, "appointment_rescheduled")))).toHaveLength(0);

      // Same-time no-op does not queue a reschedule email even when enabled.
      process.env.EMAIL_DELIVERY_ON = "true";
      await doctor.reschedule(ctx.credentials.staff, { appointmentId: visit.id, startsAt: `${date}T09:20:00Z` });
      expect(await ctx.database.db.select().from(notifications).where(and(eq(notifications.appointmentId, visit.id), eq(notifications.event, "appointment_rescheduled")))).toHaveLength(0);

      // Reschedule to 09:40Z queues one row with previousStartsAt = 09:20Z.
      await doctor.reschedule(ctx.credentials.staff, { appointmentId: visit.id, startsAt: `${date}T09:40:00Z` });
      const [queued] = await ctx.database.db.select().from(notifications).where(and(eq(notifications.appointmentId, visit.id), eq(notifications.event, "appointment_rescheduled")));
      expect(queued).toMatchObject({ channel: "email", event: "appointment_rescheduled", status: "pending", attempts: 0, previousTimezone: "UTC" });
      expect(queued.previousStartsAt?.toISOString()).toBe(`${date}T09:20:00.000Z`);

      const sentMessages: { to: string; subject: string; text: string; html: string; idempotencyKey?: string }[] = [];
      let failNext = true;
      const emailSender: EmailSender = {
        send: vi.fn(async (message) => {
          sentMessages.push(message);
          if (failNext) {
            failNext = false;
            return { status: "failed" as const, errorCode: "RESEND_REJECTED" };
          }
          return { status: "accepted" as const, providerMessageId: `email_reschedule_${sentMessages.length}` };
        }),
      };
      const delivery = createEmailDelivery(ctx.database.db, emailSender, ctx.protection, baseURL, { EMAIL_DELIVERY_ON: "true" }, ctx.clock, vi.fn());

      // Provider failure leaves the reschedule committed and lets staff retry email (not whatsapp).
      expect(await delivery.sendForAppointmentEvent(visit.id, "appointment_rescheduled")).toBe(true);
      expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, visit.id)))[0].startsAt.toISOString()).toBe(`${date}T09:40:00.000Z`);
      expect((await ctx.database.db.select().from(notifications).where(eq(notifications.id, queued.id)))[0]).toMatchObject({ status: "failed", errorCode: "RESEND_REJECTED", attempts: 1 });
      await expect(doctor.retryNotification(ctx.credentials.staff, visit.id, "appointment_rescheduled", "whatsapp")).rejects.toMatchObject({ code: "NOTIFICATION_RETRY_UNAVAILABLE" });
      await expect(doctor.retryNotification(ctx.credentials.staff, visit.id, "appointment_rescheduled", "email")).resolves.toEqual({ status: "pending", appointmentId: visit.id, event: "appointment_rescheduled", channel: "email" });

      // Retry succeeds with old & new times and idempotency key.
      expect(await delivery.sendForAppointmentEvent(visit.id, "appointment_rescheduled")).toBe(true);
      expect(sentMessages.at(-1)).toMatchObject({
        to: adminEmail,
        subject: expect.stringContaining("Appointment rescheduled"),
        idempotencyKey: `appointment-appointment_rescheduled-${visit.id}-${date}T09:40:00.000Z`,
      });
      expect(sentMessages.at(-1)?.text).toContain("Previous date and time:");
      expect(sentMessages.at(-1)?.text).toContain("09:20");
      expect(sentMessages.at(-1)?.text).toContain("New date and time:");
      expect(sentMessages.at(-1)?.text).toContain("09:40");
      expect(sentMessages.at(-1)?.html).toContain("Previous date and time:");
      expect((await ctx.database.db.select().from(notifications).where(eq(notifications.id, queued.id)))[0]).toMatchObject({ status: "accepted", attempts: 2 });

      // Re-rescheduling resets the single row and uses a fresh idempotency key.
      await doctor.reschedule(ctx.credentials.staff, { appointmentId: visit.id, startsAt: `${date}T10:00:00Z` });
      const [resetRow] = await ctx.database.db.select().from(notifications).where(and(eq(notifications.appointmentId, visit.id), eq(notifications.event, "appointment_rescheduled")));
      expect(resetRow).toMatchObject({ id: queued.id, status: "pending", attempts: 0, providerReference: null, errorCode: null });
      expect(resetRow.previousStartsAt?.toISOString()).toBe(`${date}T09:40:00.000Z`);
      expect(await delivery.sendForAppointmentEvent(visit.id, "appointment_rescheduled")).toBe(true);
      expect(sentMessages.at(-1)?.idempotencyKey).toBe(`appointment-appointment_rescheduled-${visit.id}-${date}T10:00:00.000Z`);
      expect(sentMessages.at(-1)?.text).toContain("09:40");
      expect(sentMessages.at(-1)?.text).toContain("10:00");

      // Cancelling before dispatch suppresses a pending reschedule email.
      await doctor.reschedule(ctx.credentials.staff, { appointmentId: visit.id, startsAt: `${date}T10:20:00Z` });
      await doctor.cancel(ctx.credentials.admin, doctorInput(visit.id));
      const beforeSuppressCount = sentMessages.length;
      expect(await delivery.sendForAppointmentEvent(visit.id, "appointment_rescheduled")).toBe(true);
      expect(sentMessages).toHaveLength(beforeSuppressCount);
      expect((await ctx.database.db.select().from(notifications).where(eq(notifications.id, queued.id)))[0]).toMatchObject({ status: "suppressed", errorCode: "APPOINTMENT_NO_LONGER_CURRENT" });

      // Preview Maple demo override applies to reschedule emails too.
      const demoVisit = await ctx.service.bookForClinic(ctx.credentials.admin, { ...clinicInput(`${date}T10:40:00Z`), email: "patient@mapleclinic.example" });
      await doctor.reschedule(ctx.credentials.staff, { appointmentId: demoVisit.id, startsAt: `${date}T11:00:00Z` });
      const previewDelivery = createEmailDelivery(
        ctx.database.db,
        emailSender,
        ctx.protection,
        baseURL,
        { EMAIL_DELIVERY_ON: "true", VERCEL_ENV: "preview", PREVIEW_EMAIL_OVERRIDE: "preview-inbox@example.test" },
        ctx.clock,
        vi.fn(),
      );
      expect(await previewDelivery.sendForAppointmentEvent(demoVisit.id, "appointment_rescheduled")).toBe(true);
      expect(sentMessages.at(-1)?.to).toBe("preview-inbox@example.test");
    } finally {
      if (previous === undefined) delete process.env.EMAIL_DELIVERY_ON;
      else process.env.EMAIL_DELIVERY_ON = previous;
    }
  });
});

describe("Automated 24h & 2h appointment reminders (#82)", () => {
  const reminderEnvKeys = [
    "CRON_SECRET",
    "EMAIL_DELIVERY_ON",
    "WHATSAPP_ENABLED",
    "WHATSAPP_REMINDER_TEMPLATE_NAME",
    "WHATSAPP_REMINDER_TEMPLATE_LANGUAGE",
  ] as const;

  async function withReminderEnv(overrides: Partial<Record<(typeof reminderEnvKeys)[number], string>>, run: () => Promise<void>) {
    const previous = Object.fromEntries(reminderEnvKeys.map((k) => [k, process.env[k]]));
    for (const key of reminderEnvKeys) {
      if (overrides[key] === undefined) delete process.env[key];
      else process.env[key] = overrides[key];
    }
    try {
      await run();
    } finally {
      for (const key of reminderEnvKeys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  }

  const combinedBookingEvents = {
    async created(tx: Parameters<NonNullable<typeof whatsappBookingEvents.created>>[0], event: Parameters<NonNullable<typeof whatsappBookingEvents.created>>[1]) {
      await whatsappBookingEvents.created?.(tx, event);
      await emailBookingEvents.created?.(tx, event);
      await reminderBookingEvents.created?.(tx, event);
    },
  };

  const combinedLifecycleEvents = {
    async cancelled(tx: Parameters<NonNullable<typeof reminderLifecycleEvents.cancelled>>[0], event: Parameters<NonNullable<typeof reminderLifecycleEvents.cancelled>>[1]) {
      await whatsappCancellationEvents.cancelled?.(tx, event);
      await emailCancellationEvents.cancelled?.(tx, event);
      await reminderLifecycleEvents.cancelled?.(tx, event);
    },
    async rescheduled(tx: Parameters<NonNullable<typeof reminderLifecycleEvents.rescheduled>>[0], event: Parameters<NonNullable<typeof reminderLifecycleEvents.rescheduled>>[1]) {
      await emailCancellationEvents.rescheduled?.(tx, event);
      await reminderLifecycleEvents.rescheduled?.(tx, event);
    },
    async statusUpdated(tx: Parameters<NonNullable<typeof reminderLifecycleEvents.statusUpdated>>[0], event: Parameters<NonNullable<typeof reminderLifecycleEvents.statusUpdated>>[1]) {
      await reminderLifecycleEvents.statusUpdated?.(tx, event);
    },
  };

  const makeBookingService = (clock = ctx.clock) => createBookingService(
    ctx.database.db,
    { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) },
    ctx.protection,
    clock,
    combinedBookingEvents,
  );

  const makeDoctorService = (clock = ctx.clock) => createDoctorAppointmentsService(
    ctx.database.db,
    ctx.identity.access,
    () => ctx.protection,
    clock,
    combinedLifecycleEvents,
  );

  const makePatientCancelService = (clock = ctx.clock) => createPatientCancellationService(
    ctx.database.db,
    ctx.identity.patientAccess,
    clock,
    {
      async cancelled(tx, event) {
        await whatsappCancellationEvents.cancelled?.(tx, event);
        await reminderLifecycleEvents.cancelled?.(tx, event);
      },
    },
  );

  it("atomically enqueues 24h & 2h reminders for consented web bookings, skips WhatsApp for clinic bookings, and skips short-lead reminders", async () => {
    await withReminderEnv({
      CRON_SECRET: "synthetic-cron-secret",
      EMAIL_DELIVERY_ON: "true",
      WHATSAPP_ENABLED: "true",
      WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
      WHATSAPP_REMINDER_TEMPLATE_LANGUAGE: "en",
    }, async () => {
      // ctx.clock is before 2026-11-10 (>48h out -> both 24h & 2h eligible).
      const booking = makeBookingService();
      const webVisit = await booking.bookPatient(ctx.credentials.patient, { ...input(`${date}T09:00:00Z`), phone: "+91 98765 00111", whatsappConsent: true });
      const webRows = await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, webVisit.id));
      const webReminders = webRows.filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(webReminders).toHaveLength(4);
      for (const channel of ["email", "whatsapp"] as const) {
        expect(webReminders.find((r) => r.channel === channel && r.event === "reminder_24h")?.scheduledSendAt.toISOString())
          .toBe("2026-11-09T09:00:00.000Z");
        expect(webReminders.find((r) => r.channel === channel && r.event === "reminder_2h")?.scheduledSendAt.toISOString())
          .toBe("2026-11-10T07:00:00.000Z");
      }

      // Clinic receptionist booking queues email reminders only, never WhatsApp.
      const clinicVisit = await booking.bookForClinic(ctx.credentials.admin, clinicInput(`${date}T09:20:00Z`));
      const clinicReminders = (await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, clinicVisit.id)))
        .filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(clinicReminders.map((r) => `${r.channel}:${r.event}`).sort()).toEqual([
        "email:reminder_24h",
        "email:reminder_2h",
      ]);

      // Short-lead booking: booked 10 hours before start -> skips 24h reminder, queues only 2h reminder.
      const tenHoursBefore = () => new Date(`${date}T00:00:00.000Z`);
      const shortLeadBooking = makeBookingService(tenHoursBefore);
      const shortVisit = await shortLeadBooking.bookPatient(ctx.credentials.other, { ...input(`${date}T10:00:00Z`), phone: "+91 98765 00222", whatsappConsent: true });
      const shortReminders = (await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, shortVisit.id)))
        .filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(shortReminders.map((r) => `${r.channel}:${r.event}`).sort()).toEqual([
        "email:reminder_2h",
        "whatsapp:reminder_2h",
      ]);

      // Last-minute booking: booked 1h30m before start -> skips both 24h and 2h reminders.
      const ninetyMinBefore = () => new Date(`${date}T09:10:00.000Z`);
      const lastMinVisit = await makeBookingService(ninetyMinBefore).bookForClinic(ctx.credentials.admin, clinicInput(`${date}T10:40:00Z`));
      const lastMinReminders = (await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, lastMinVisit.id)))
        .filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(lastMinReminders).toHaveLength(0);
    });
  });

  it("suppresses pending reminders on patient cancel, staff cancel, completed, no_show, and WhatsApp consent withdrawal", async () => {
    await withReminderEnv({
      CRON_SECRET: "synthetic-cron-secret",
      EMAIL_DELIVERY_ON: "true",
      WHATSAPP_ENABLED: "true",
      WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
      WHATSAPP_REMINDER_TEMPLATE_LANGUAGE: "en",
    }, async () => {
      const booking = makeBookingService();
      const doctor = makeDoctorService();
      const patientCancel = makePatientCancelService();

      // 1. Patient self-cancellation suppresses all pending reminders.
      const v1 = await booking.bookPatient(ctx.credentials.patient, { ...input(`${date}T09:00:00Z`), phone: "+91 98765 00111", whatsappConsent: true });
      await patientCancel.cancel(ctx.credentials.patient, { appointmentId: v1.id });
      const v1Reminders = (await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, v1.id)))
        .filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(v1Reminders).toHaveLength(4);
      expect(v1Reminders.every((r) => r.status === "suppressed")).toBe(true);

      // 2. Staff cancellation suppresses all pending reminders.
      const v2 = await booking.bookForClinic(ctx.credentials.admin, clinicInput(`${date}T09:20:00Z`));
      await doctor.cancel(ctx.credentials.admin, doctorInput(v2.id));
      const v2Reminders = (await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, v2.id)))
        .filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(v2Reminders.every((r) => r.status === "suppressed")).toBe(true);

      // 3. Marking completed suppresses pending reminders.
      const v3 = await booking.bookForClinic(ctx.credentials.admin, clinicInput(`${date}T09:40:00Z`));
      await doctor.updateStatus(ctx.credentials.staff, { appointmentId: v3.id, status: "completed" });
      const v3Reminders = (await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, v3.id)))
        .filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(v3Reminders.every((r) => r.status === "suppressed")).toBe(true);

      // 4. Marking no_show suppresses pending reminders.
      const v4 = await booking.bookForClinic(ctx.credentials.admin, clinicInput(`${date}T10:00:00Z`));
      await doctor.updateStatus(ctx.credentials.staff, { appointmentId: v4.id, status: "no_show" });
      const v4Reminders = (await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, v4.id)))
        .filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(v4Reminders.every((r) => r.status === "suppressed")).toBe(true);

      // 5. Withdrawing WhatsApp consent suppresses ALL pending WhatsApp notifications (confirmation + 24h + 2h) while keeping email reminders pending.
      const v5 = await booking.bookPatient(ctx.credentials.other, { ...input(`${date}T10:20:00Z`), phone: "+91 98765 00222", whatsappConsent: true });
      const withdraw = createWhatsAppConsentHandler(ctx.database.db, ctx.identity.patientAccess, () => baseURL);
      const res = await withdraw(ctx.httpRequest("whatsapp-consent", "other", { appointmentId: v5.id }));
      expect(res.status).toBe(200);
      const v5Rows = await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, v5.id));
      const v5Wa = v5Rows.filter((r) => r.channel === "whatsapp");
      const v5EmailReminders = v5Rows.filter((r) => r.channel === "email" && (r.event === "reminder_24h" || r.event === "reminder_2h"));
      expect(v5Wa).toHaveLength(3);
      expect(v5Wa.every((r) => r.status === "suppressed" && r.errorCode === "CONSENT_WITHDRAWN")).toBe(true);
      expect(v5EmailReminders).toHaveLength(2);
      expect(v5EmailReminders.every((r) => r.status === "pending")).toBe(true);
    });
  });

  it("reschedules reminders atomically without duplicates and suppresses them when moved to short lead time", async () => {
    await withReminderEnv({
      CRON_SECRET: "synthetic-cron-secret",
      EMAIL_DELIVERY_ON: "true",
      WHATSAPP_ENABLED: "true",
      WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
      WHATSAPP_REMINDER_TEMPLATE_LANGUAGE: "en",
    }, async () => {
      const booking = makeBookingService();
      const visit = await booking.bookPatient(ctx.credentials.patient, { ...input(`${date}T09:00:00Z`), phone: "+91 98765 00111", whatsappConsent: true });

      // Simulate reminder_24h already accepted for the original slot before doctor reschedules.
      await ctx.database.db.update(notifications)
        .set({ status: "accepted", attempts: 1, providerReference: "old_ref" })
        .where(and(eq(notifications.appointmentId, visit.id), eq(notifications.event, "reminder_24h")));

      // Reschedule 2 hours later on the same date -> resets accepted reminder_24h back to pending with new scheduledSendAt.
      const doctor = makeDoctorService();
      await doctor.reschedule(ctx.credentials.staff, { appointmentId: visit.id, startsAt: `${date}T11:00:00Z` });
      const rescheduledRows = (await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, visit.id)))
        .filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(rescheduledRows).toHaveLength(4);
      for (const row of rescheduledRows.filter((r) => r.event === "reminder_24h")) {
        expect(row).toMatchObject({ status: "pending", attempts: 0, providerReference: null });
        expect(row.scheduledSendAt.toISOString()).toBe("2026-11-09T11:00:00.000Z");
      }
      for (const row of rescheduledRows.filter((r) => r.event === "reminder_2h")) {
        expect(row.scheduledSendAt.toISOString()).toBe("2026-11-10T09:00:00.000Z");
      }

      // Reschedule when only 1h20m remains before the new slot -> suppresses both pending reminders.
      const lateDoctor = makeDoctorService(() => new Date(`${date}T09:00:00.000Z`));
      await lateDoctor.reschedule(ctx.credentials.staff, { appointmentId: visit.id, startsAt: `${date}T10:20:00Z` });
      const suppressedRows = (await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, visit.id)))
        .filter((r) => r.event === "reminder_24h" || r.event === "reminder_2h");
      expect(suppressedRows.every((r) => r.status === "suppressed" && r.errorCode === "APPOINTMENT_RESCHEDULED_TOO_SOON")).toBe(true);
    });
  });

  it("dispatches due reminders safely with SKIP LOCKED concurrency, enforces CRON_SECRET guard, suppresses late runs, and applies retry backoff", async () => {
    await withReminderEnv({
      CRON_SECRET: "synthetic-cron-secret",
      EMAIL_DELIVERY_ON: "true",
      WHATSAPP_ENABLED: "true",
      WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
      WHATSAPP_REMINDER_TEMPLATE_LANGUAGE: "en",
    }, async () => {
      const booking = makeBookingService();
      const visit = await booking.bookPatient(ctx.credentials.patient, { ...input(`${date}T09:00:00Z`), phone: "+91 98765 00111", whatsappConsent: true });

      // Mark initial booking_created rows accepted so the sweep isolates reminder behavior.
      await ctx.database.db.update(notifications)
        .set({ status: "accepted", attempts: 1 })
        .where(and(eq(notifications.appointmentId, visit.id), eq(notifications.event, "booking_created")));

      const metaCalls: { url: string; body: Record<string, unknown> }[] = [];
      const emailCalls: { url: string; body: Record<string, unknown>; idempotencyKey: string | null }[] = [];
      const mockFetch: typeof fetch = vi.fn(async (url, init) => {
        const target = String(url);
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (target.includes("api.resend.com")) {
          const headers = new Headers(init?.headers);
          emailCalls.push({ url: target, body, idempotencyKey: headers.get("Idempotency-Key") });
          return Response.json({ id: `email.rem.${emailCalls.length}` });
        }
        metaCalls.push({ url: target, body });
        return Response.json({ messages: [{ id: `wamid.rem.${metaCalls.length}` }] });
      });

      const sweepEnv: Record<string, string> = {
        CRON_SECRET: "synthetic-cron-secret",
        EMAIL_DELIVERY_ON: "true",
        RESEND_API_KEY: "re_synthetic_test_key",
        EMAIL_FROM: "Booking Test <no-reply@example.test>",
        APP_URL: baseURL,
        BOOKING_DATA_KEY: ctx.protectionKey,
        WHATSAPP_ENABLED: "true",
        WHATSAPP_ACCESS_TOKEN: "synthetic-live-token",
        WHATSAPP_API_VERSION: "v25.0",
        WHATSAPP_PHONE_NUMBER_ID: "987654321",
        WHATSAPP_TEMPLATE_NAME: "appointment_confirmed",
        WHATSAPP_TEMPLATE_LANGUAGE: "en",
        WHATSAPP_TEMPLATE_MODE: "appointment",
        WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
        WHATSAPP_REMINDER_TEMPLATE_LANGUAGE: "en",
      };

      // 1. Before 24h trigger (2026-11-08T09:00:00Z): nothing due.
      const early = await runDueNotifications(() => ctx.database.db, sweepEnv, {
        clock: () => new Date("2026-11-08T09:00:00.000Z"),
        request: mockFetch,
      });
      expect(early).toEqual({ email: 0, whatsapp: 0 });
      expect(metaCalls).toHaveLength(0);
      expect(emailCalls).toHaveLength(0);

      // 2. When CRON_SECRET is "0" (disabled) at 24h trigger time, reminders are NOT dispatched.
      const disabledSweep = await runDueNotifications(() => ctx.database.db, { ...sweepEnv, CRON_SECRET: "0" }, {
        clock: () => new Date("2026-11-09T09:05:00.000Z"),
        request: mockFetch,
      });
      expect(disabledSweep).toEqual({ email: 0, whatsapp: 0 });
      expect(metaCalls).toHaveLength(0);
      expect(emailCalls).toHaveLength(0);

      // 3. Concurrent sweeps at 24h trigger time (2026-11-09T09:05:00Z): SKIP LOCKED prevents double-send.
      const [sweepA, sweepB] = await Promise.all([
        runDueNotifications(() => ctx.database.db, sweepEnv, {
          clock: () => new Date("2026-11-09T09:05:00.000Z"),
          request: mockFetch,
        }),
        runDueNotifications(() => ctx.database.db, sweepEnv, {
          clock: () => new Date("2026-11-09T09:05:00.000Z"),
          request: mockFetch,
        }),
      ]);
      expect(sweepA.email + sweepB.email).toBe(1);
      expect(sweepA.whatsapp + sweepB.whatsapp).toBe(1);
      expect(emailCalls).toHaveLength(1);
      expect(emailCalls[0].body).toMatchObject({
        subject: expect.stringContaining("in 24 hours"),
        text: expect.stringContaining("in 24 hours"),
      });
      expect(emailCalls[0].idempotencyKey).toBe(`appointment-reminder_24h-${visit.id}-${date}T09:00:00.000Z`);
      expect(metaCalls).toHaveLength(1);
      expect(metaCalls[0].body).toMatchObject({
        to: "919876500111",
        template: {
          name: "appointment_reminder",
          language: { code: "en" },
        },
      });
      const accepted24h = await ctx.database.db.select().from(notifications)
        .where(and(eq(notifications.appointmentId, visit.id), eq(notifications.event, "reminder_24h")));
      expect(accepted24h).toHaveLength(2);
      expect(accepted24h.every((r) => r.status === "accepted" && r.errorCode === null)).toBe(true);

      // 4. Retryable failure on 2h WhatsApp reminder schedules exponential backoff without touching appointment status.
      const report = vi.fn();
      const rateLimitFetch: typeof fetch = vi.fn(async () => Response.json({ error: { code: 130429, message: "+919876500111 rate limit" } }, { status: 429 }));
      const twoHoursAt = new Date(`${date}T07:00:00.000Z`);
      await runDueNotifications(() => ctx.database.db, sweepEnv, {
        clock: () => twoHoursAt,
        request: rateLimitFetch,
        report,
      });
      const [wa2h] = await ctx.database.db.select().from(notifications)
        .where(and(eq(notifications.appointmentId, visit.id), eq(notifications.channel, "whatsapp"), eq(notifications.event, "reminder_2h")));
      expect(wa2h).toMatchObject({ status: "pending", attempts: 1, errorCode: "META_130429" });
      expect(wa2h.scheduledSendAt.getTime()).toBe(twoHoursAt.getTime() + 60_000);
      expect(JSON.stringify(report.mock.calls)).not.toContain("9876500111");
      expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, visit.id)))[0].status).toBe("confirmed");

      // 5. If the appointment has already started before the next sweep, pending reminder is suppressed instead of sent late.
      const lateSweep = await runDueNotifications(() => ctx.database.db, sweepEnv, {
        clock: () => new Date(`${date}T09:05:00.000Z`),
        request: mockFetch,
      });
      expect(lateSweep.whatsapp).toBe(1);
      expect(metaCalls).toHaveLength(1);
      const [suppressed2h] = await ctx.database.db.select().from(notifications).where(eq(notifications.id, wa2h.id));
      expect(suppressed2h).toMatchObject({ status: "suppressed", errorCode: "INACTIVE_CONSENT_OR_VISIT" });
    });
  });
});
