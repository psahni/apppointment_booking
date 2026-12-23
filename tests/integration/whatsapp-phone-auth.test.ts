import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { appointments } from "@/db/schema/booking";
import { notifications } from "@/db/schema/notifications";
import { createPatientBookingAccess } from "@/modules/booking/access";
import { createDoctorAppointmentsService } from "@/modules/booking/doctor-appointments";
import { createHostedBookingService } from "@/modules/booking/hosted";
import { createPatientAppointmentsService } from "@/modules/booking/patient-appointments";
import { createBookingService } from "@/modules/booking/service";
import { createIdentity } from "@/modules/identity/create-auth";
import { createPatientAuthHandler } from "@/modules/identity/patient-http";
import { internalWhatsAppEmail, WHATSAPP_LOGIN_COOKIE } from "@/modules/identity/whatsapp-login";
import { createWhatsAppConversationService } from "@/modules/notifications/conversation-service";
import {
  emailBookingEvents,
  emailCancellationEvents,
  reminderBookingEvents,
  reminderLifecycleEvents,
  whatsappBookingEvents,
  whatsappCancellationEvents,
} from "@/modules/notifications/events";
import { createSlotAvailabilityService } from "@/modules/scheduling/slots";
import { unconfiguredMailer } from "@/platform/mail";
import { baseURL, date, doctorInput, setupBookingIntegration } from "./booking-fixtures";

const ctx = setupBookingIntegration("whatsapp_phone_auth_test");
const publicNumber = "+919800001234";

function cookieFrom(response: Response, name?: string) {
  const cookies = response.headers.getSetCookie().map((entry) => entry.split(";")[0]);
  if (name) return cookies.find((entry) => entry.startsWith(`${name}=`)) ?? "";
  return cookies.join("; ");
}

function createTestWhatsAppAuth(clock = ctx.clock) {
  const identity = createIdentity({
    db: ctx.database.db,
    baseURL,
    patientSecret: "patient-auth-secret-minimum-thirty-two-bytes-1",
    staffSecret: "staff-auth-secret-minimum-thirty-two-bytes-2",
    mailer: unconfiguredMailer,
    testMode: true,
    bookingDataKey: ctx.protectionKey,
    whatsappPublicNumber: publicNumber,
    clock,
  });
  const handler = createPatientAuthHandler(() => identity.patient, () => baseURL, () => true);
  return { identity, handler };
}

function postAuth(handler: (req: Request) => Promise<Response>, action: string, body: object = {}, cookie = "") {
  return handler(new Request(`${baseURL}/api/auth/patient/${action}`, {
    method: "POST",
    headers: {
      origin: baseURL,
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  }));
}

describe("Phone-first WhatsApp & inbound Sign in with WhatsApp (#84)", () => {
  it("completes inbound Sign in with WhatsApp end-to-end, enforces single-use & browser binding, and supports email-less web booking", async () => {
    let now = new Date(ctx.now);
    const clock = () => now;
    const { identity, handler } = createTestWhatsAppAuth(clock);

    const bookingWithAllEvents = createBookingService(
      ctx.database.db,
      { ...identity.access, requirePatientAccess: createPatientBookingAccess(identity.patient) },
      ctx.protection,
      clock,
      {
        async created(tx, event) {
          await whatsappBookingEvents.created?.(tx, event);
          await emailBookingEvents.created?.(tx, event);
          await reminderBookingEvents.created?.(tx, event);
        },
      },
    );
    const send = vi.fn(async () => {});
    const flow = createWhatsAppConversationService(
      ctx.database.db,
      bookingWithAllEvents,
      createSlotAvailabilityService(ctx.database.db, clock),
      identity.patient,
      { send },
      ctx.protectionKey,
      clock,
    );

    // 1. Browser starts Sign in with WhatsApp -> gets code, wa.me URL, SVG QR, and HttpOnly browser cookie.
    const startRes = await postAuth(handler, "whatsapp/start");
    expect(startRes.status).toBe(200);
    expect(startRes.headers.get("cache-control")).toBe("private, no-store");
    const started = await startRes.json() as { code: string; whatsappUrl: string; qrSvg: string; expiresAt: string };
    expect(started.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(started.whatsappUrl).toBe(`https://wa.me/919800001234?text=LOGIN%20${started.code}`);
    expect(started.qrSvg).toContain("<svg");
    const browserCookie = cookieFrom(startRes, WHATSAPP_LOGIN_COOKIE);
    expect(browserCookie).toContain(`${WHATSAPP_LOGIN_COOKIE}=`);

    // 2. Poll before WhatsApp send -> pending.
    const pendingRes = await postAuth(handler, "whatsapp/poll", {}, browserCookie);
    expect(pendingRes.status).toBe(200);
    expect(await pendingRes.json()).toEqual({ status: "pending" });

    // 3. Another browser without the challenge cookie cannot claim the session.
    const foreignBefore = await postAuth(handler, "whatsapp/poll", {});
    expect(await foreignBefore.json()).toEqual({ status: "expired" });

    // 4. Patient sends LOGIN <CODE> via signed WhatsApp webhook (brand-new WhatsApp number).
    const phone = "+919876543288";
    const loginReply = await flow.process(phone, randomUUID(), `LOGIN ${started.code}`);
    expect(loginReply?.reply).toEqual({
      type: "text",
      body: expect.stringContaining("You’re signed in"),
    });

    // 5. Foreign browser with a forged cookie still cannot claim the verified challenge.
    const forgedPoll = await postAuth(handler, "whatsapp/poll", {}, `${WHATSAPP_LOGIN_COOKIE}=forged-token`);
    expect(await forgedPoll.json()).toEqual({ status: "expired" });

    // 6. Originating browser polls -> authenticated and receives standard nuvortiq-patient session cookie.
    const authRes = await postAuth(handler, "whatsapp/poll", {}, browserCookie);
    expect(authRes.status).toBe(200);
    expect(await authRes.json()).toEqual({ status: "authenticated" });
    const sessionCookie = cookieFrom(authRes, "nuvortiq-patient.session_token");
    expect(sessionCookie).toContain("nuvortiq-patient.session_token=");

    // 7. Replaying the poll with the same challenge cookie fails cleanly (single-use).
    const replayRes = await postAuth(handler, "whatsapp/poll", {}, browserCookie);
    expect(await replayRes.json()).toEqual({ status: "expired" });

    // 8. Patient session works on /book (hosted.view returns email: null and pre-filled decrypted phone) and is isolated from /admin.
    const patientHeaders = new Headers({ cookie: sessionCookie });
    await expect(identity.access.requireClinicAccess(patientHeaders)).rejects.toThrow();

    const hosted = createHostedBookingService(ctx.database.db, identity.patientAccess, clock, ctx.protectionKey);
    const view = await hosted.view(patientHeaders, date);
    expect(view.email).toBeNull();
    expect(view.phone).toBe(phone);

    // 9. Book on web without email (with Resend + reminders env enabled) -> succeeds, skips email jobs, keeps WhatsApp jobs.
    const prevEnv = {
      LOCAL_AUTH_EMAIL_PREVIEW: process.env.LOCAL_AUTH_EMAIL_PREVIEW,
      CRON_SECRET: process.env.CRON_SECRET,
      WHATSAPP_ENABLED: process.env.WHATSAPP_ENABLED,
      WHATSAPP_TEMPLATE_LANGUAGE: process.env.WHATSAPP_TEMPLATE_LANGUAGE,
    };
    process.env.LOCAL_AUTH_EMAIL_PREVIEW = "true";
    process.env.CRON_SECRET = "test-cron-secret";
    process.env.WHATSAPP_ENABLED = "true";
    process.env.WHATSAPP_TEMPLATE_LANGUAGE = "en_US";
    try {
      const receipt = await bookingWithAllEvents.bookPatient(patientHeaders, {
        requestId: randomUUID(),
        startsAt: "2026-11-11T09:00:00Z",
        name: "Phone Only Web Patient",
        phone,
        whatsappConsent: true,
      });

      const [saved] = await ctx.database.db.select().from(appointments).where(eq(appointments.id, receipt.id));
      expect(saved.whatsappNumberVerified).toBe(true);
      expect(ctx.protection.decrypt(saved.id, saved.contactCiphertext)).toEqual({
        name: "Phone Only Web Patient",
        phone,
      });

      // Zero email notifications or email reminders queued; WhatsApp booking confirmation & reminders ARE queued.
      const queued = await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, receipt.id));
      expect(queued.filter((n) => n.channel === "email")).toHaveLength(0);
      expect(queued.filter((n) => n.channel === "whatsapp").map((n) => n.event).sort()).toEqual([
        "booking_created",
        "reminder_24h",
        "reminder_2h",
      ]);

      // Patient sees the booking in My appointments.
      const list = await createPatientAppointmentsService(ctx.database.db, identity.patientAccess, clock).list(patientHeaders);
      expect(list).toHaveLength(1);
      expect(list[0].id).toBe(receipt.id);

      // Doctor sees the appointment cleanly without email, and cancelling does not enqueue an email job.
      const doctor = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => ctx.protection, clock, {
        async cancelled(tx, event) {
          await whatsappCancellationEvents.cancelled?.(tx, event);
          await emailCancellationEvents.cancelled?.(tx, event);
          await reminderLifecycleEvents.cancelled?.(tx, event);
        },
      });
      const agenda = await doctor.view(ctx.credentials.admin, "2026-11-11");
      expect(agenda.appointments[0].contact).toEqual({ name: "Phone Only Web Patient", phone });
      await doctor.cancel(ctx.credentials.admin, doctorInput(receipt.id));
      const afterCancel = await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, receipt.id));
      expect(afterCancel.filter((n) => n.channel === "email")).toHaveLength(0);
      expect(afterCancel.some((n) => n.channel === "whatsapp" && n.event === "appointment_cancelled")).toBe(true);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }

    // 10. Advance time past 5 minutes -> an unverified challenge expires cleanly at both webhook and poll.
    const secondStart = await postAuth(handler, "whatsapp/start");
    const secondChallenge = await secondStart.json() as { code: string };
    const secondCookie = cookieFrom(secondStart, WHATSAPP_LOGIN_COOKIE);
    now = new Date(now.getTime() + 6 * 60_000);
    const expiredWebhook = await flow.process(phone, randomUUID(), `LOGIN ${secondChallenge.code}`);
    expect(expiredWebhook?.reply.body).toContain("expired");
    const expiredPoll = await postAuth(handler, "whatsapp/poll", {}, secondCookie);
    expect(await expiredPoll.json()).toEqual({ status: "expired" });
  });

  it("lets a WhatsApp-booked patient sign in on web to view their chat booking without disturbing active chat state, and blocks @whatsapp.local email OTP", async () => {
    const { identity, handler } = createTestWhatsAppAuth();
    const waBooking = createBookingService(
      ctx.database.db,
      { ...identity.access, requirePatientAccess: createPatientBookingAccess(identity.patient) },
      ctx.protection,
      ctx.clock,
      whatsappBookingEvents,
    );
    const send = vi.fn(async () => {});
    const flow = createWhatsAppConversationService(
      ctx.database.db,
      waBooking,
      createSlotAvailabilityService(ctx.database.db, ctx.clock),
      identity.patient,
      { send },
      ctx.protectionKey,
      ctx.clock,
    );

    // 1. Book in WhatsApp chat without email.
    const phone = "+919876543289";
    await flow.process(phone, randomUUID(), "book");
    const dates = await flow.process(phone, randomUUID(), "Chat First Patient");
    const dateId = dates?.reply.type === "list" ? dates.reply.rows[0].id : "";
    const times = await flow.process(phone, randomUUID(), dateId);
    const slotId = times?.reply.type === "list" ? times.reply.rows[0].id : "";
    await flow.process(phone, randomUUID(), slotId);
    await flow.process(phone, randomUUID(), "confirm_no_updates");

    // 2. Start a second booking chat (returning user jumps straight to SELECTING_DATE), then send a web LOGIN code -> booking state stays intact!
    const returningDates = await flow.process(phone, randomUUID(), "book");
    expect(returningDates?.state).toBe("SELECTING_DATE");
    const startRes = await postAuth(handler, "whatsapp/start");
    const { code } = await startRes.json() as { code: string };
    const browserCookie = cookieFrom(startRes, WHATSAPP_LOGIN_COOKIE);
    await flow.process(phone, randomUUID(), `LOGIN ${code}`);

    // Selecting a date next still continues the booking chat cleanly without being reset by LOGIN.
    const nextDateId = returningDates?.reply.type === "list" ? returningDates.reply.rows[0].id : "";
    const afterLoginDate = await flow.process(phone, randomUUID(), nextDateId);
    expect(afterLoginDate?.state).toBe("SELECTING_SLOT");

    // 3. Browser completes Sign in with WhatsApp and sees the appointment booked in WhatsApp chat!
    const authRes = await postAuth(handler, "whatsapp/poll", {}, browserCookie);
    expect(await authRes.json()).toEqual({ status: "authenticated" });
    const sessionCookie = cookieFrom(authRes, "nuvortiq-patient.session_token");
    const list = await createPatientAppointmentsService(ctx.database.db, identity.patientAccess, ctx.clock).list(new Headers({ cookie: sessionCookie }));
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe("confirmed");

    // 4. Attempting email OTP against an internal @whatsapp.local placeholder is explicitly rejected (403).
    const fakeEmail = internalWhatsAppEmail("b".repeat(64));
    const blockedOtp = await postAuth(handler, "email-otp/send-verification-otp", { email: fakeEmail, type: "sign-in" });
    expect(blockedOtp.status).toBe(403);
  });
});
