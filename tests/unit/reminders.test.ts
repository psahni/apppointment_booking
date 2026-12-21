import { describe, expect, it, vi } from "vitest";
import { createCronNotificationsHandler, isAuthorizedCronRequest } from "@/modules/notifications/cron-http";
import { createMetaReminderWhatsApp, readWhatsAppConfig } from "@/modules/notifications/meta";
import {
  computeReminderSchedule,
  readCronSecret,
  readWhatsAppReminderTemplate,
  REMINDER_GRACE_MS,
  remindersEnabled,
  whatsappRemindersQueueEnabled,
} from "@/modules/notifications/reminders";

describe("Reminder scheduling & configuration (#82)", () => {
  it("computes exact 24h and 2h UTC trigger times across DST boundaries", () => {
    // 2026-03-29 is UK spring-forward DST; 24h and 2h before UTC instant must remain exact durations.
    const startsAt = new Date("2026-03-29T10:00:00.000Z");
    const bookedAt = new Date("2026-03-27T08:00:00.000Z");
    const schedule = computeReminderSchedule(startsAt, bookedAt);
    expect(schedule).toEqual([
      { event: "reminder_24h", scheduledSendAt: new Date("2026-03-28T10:00:00.000Z") },
      { event: "reminder_2h", scheduledSendAt: new Date("2026-03-29T08:00:00.000Z") },
    ]);
  });

  it("skips reminders that have passed or fall inside the 15-minute grace window", () => {
    const startsAt = new Date("2026-12-21T10:00:00.000Z");

    // Exactly 24h + 15m before start -> reminder_24h falls on grace boundary and is skipped; reminder_2h is kept.
    const at24hBoundary = new Date(startsAt.getTime() - 24 * 60 * 60 * 1000 - REMINDER_GRACE_MS);
    expect(computeReminderSchedule(startsAt, at24hBoundary).map((r) => r.event)).toEqual(["reminder_2h"]);

    // 10 hours before start -> only reminder_2h is eligible.
    expect(computeReminderSchedule(startsAt, new Date("2026-12-21T00:00:00.000Z")).map((r) => r.event)).toEqual(["reminder_2h"]);

    // 2 hours 10 minutes before start -> both are within grace window or passed, so none scheduled.
    expect(computeReminderSchedule(startsAt, new Date("2026-12-21T07:50:00.000Z"))).toEqual([]);
  });

  it("uses CRON_SECRET as the single switch (unset/blank/0 = disabled) and validates WhatsApp reminder template settings without leaking secrets", () => {
    expect(readCronSecret({})).toBeNull();
    expect(readCronSecret({ CRON_SECRET: "" })).toBeNull();
    expect(readCronSecret({ CRON_SECRET: "   " })).toBeNull();
    expect(readCronSecret({ CRON_SECRET: "0" })).toBeNull();
    expect(readCronSecret({ CRON_SECRET: "super-secret-token" })).toBe("super-secret-token");

    expect(remindersEnabled({})).toBe(false);
    expect(remindersEnabled({ CRON_SECRET: "0" })).toBe(false);
    expect(remindersEnabled({ CRON_SECRET: "super-secret-token" })).toBe(true);

    expect(readWhatsAppReminderTemplate({})).toBeNull();
    expect(readWhatsAppReminderTemplate({ WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder" })).toEqual({
      name: "appointment_reminder",
      language: "en",
    });
    expect(readWhatsAppReminderTemplate({
      WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
      WHATSAPP_TEMPLATE_LANGUAGE: "en_GB",
    })).toEqual({ name: "appointment_reminder", language: "en_GB" });
    expect(readWhatsAppReminderTemplate({
      WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
      WHATSAPP_TEMPLATE_LANGUAGE: "en_US",
      WHATSAPP_REMINDER_TEMPLATE_LANGUAGE: "en",
    })).toEqual({ name: "appointment_reminder", language: "en" });

    expect(() => readWhatsAppReminderTemplate({ WHATSAPP_REMINDER_TEMPLATE_NAME: "bad secret value!" }))
      .toThrow("Invalid WhatsApp reminder template configuration. See .env.example.");
    expect(() => readWhatsAppReminderTemplate({
      WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
      WHATSAPP_TEMPLATE_LANGUAGE: "bad-lang",
    })).toThrow("Invalid WhatsApp reminder template configuration. See .env.example.");

    expect(whatsappRemindersQueueEnabled({ CRON_SECRET: "super-secret-token", WHATSAPP_ENABLED: "true" })).toBe(false);
    expect(whatsappRemindersQueueEnabled({
      CRON_SECRET: "super-secret-token",
      WHATSAPP_ENABLED: "true",
      WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
    })).toBe(true);
    expect(whatsappRemindersQueueEnabled({
      CRON_SECRET: "0",
      WHATSAPP_ENABLED: "true",
      WHATSAPP_REMINDER_TEMPLATE_NAME: "appointment_reminder",
    })).toBe(false);
  });
});

describe("Meta WhatsApp reminder sender (#82)", () => {
  const dynamicEnv = {
    WHATSAPP_ENABLED: "true",
    WHATSAPP_ACCESS_TOKEN: "private-live-token",
    WHATSAPP_API_VERSION: "v25.0",
    WHATSAPP_PHONE_NUMBER_ID: "987654321",
    WHATSAPP_TEMPLATE_NAME: "appointment_confirmed",
    WHATSAPP_TEMPLATE_LANGUAGE: "en",
    WHATSAPP_TEMPLATE_MODE: "appointment",
  };
  const visit = { startsAt: new Date("2026-12-21T08:00:00.000Z"), timezone: "Asia/Kolkata" };

  it("sends the configured reminder template with 4 body params to dynamic E.164 recipients", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ messages: [{ id: "wamid.rem24" }] }));
    const sender = createMetaReminderWhatsApp(
      readWhatsAppConfig(dynamicEnv)!,
      { name: "appointment_reminder", language: "en" },
      request,
    );
    const result = await sender.send(visit, {
      to: "+919876500111",
      event: "reminder_24h",
      clinic: { clinicName: "Maple Clinic", doctorName: "Dr. Patel" },
    });
    expect(result).toEqual({ status: "accepted", apiMessageId: "wamid.rem24" });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
      messaging_product: "whatsapp",
      to: "919876500111",
      type: "template",
      template: {
        name: "appointment_reminder",
        language: { code: "en" },
        components: [{
          type: "body",
          parameters: [
            { type: "text", text: "24 hours" },
            { type: "text", text: "21 Dec 2026, 13:30" },
            { type: "text", text: "Asia/Kolkata" },
            { type: "text", text: "Maple Clinic (Dr. Patel)" },
          ],
        }],
      },
    });
  });

  it("honors WHATSAPP_TEST_RECIPIENT in non-production and rejects invalid recipients or events", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ messages: [{ id: "wamid.rem2" }] }));
    const testSender = createMetaReminderWhatsApp(
      readWhatsAppConfig({ ...dynamicEnv, WHATSAPP_TEST_RECIPIENT: "+919876543210" })!,
      { name: "appointment_reminder", language: "en" },
      request,
    );
    await testSender.send(visit, { to: "+919111122222", event: "reminder_2h" });
    const body = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(body.to).toBe("919876543210");
    expect(body.template.components[0].parameters[0].text).toBe("2 hours");

    const liveSender = createMetaReminderWhatsApp(
      readWhatsAppConfig(dynamicEnv)!,
      { name: "appointment_reminder", language: "en" },
      request,
    );
    expect(await liveSender.send(visit, { to: "9876500111", event: "reminder_2h" }))
      .toEqual({ status: "failed", errorCode: "INVALID_WHATSAPP_RECIPIENT", retryable: false });
    expect(await liveSender.send(visit, { to: "+919876500111", event: "booking_created" }))
      .toEqual({ status: "failed", errorCode: "UNSUPPORTED_NOTIFICATION_EVENT", retryable: false });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("falls back from regional language (en_US) to base language (en) on META_132001 and sanitizes whitespace in template params", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: 132001, message: "Template name does not exist in the translation" } }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ messages: [{ id: "wamid.fallback.ok" }] }));
    const sender = createMetaReminderWhatsApp(
      readWhatsAppConfig(dynamicEnv)!,
      { name: "appointment_reminder", language: "en_US" },
      request,
    );
    const result = await sender.send(visit, {
      to: "+919876500111",
      event: "reminder_24h",
      clinic: { clinicName: "Maple\nClinic", doctorName: "Dr.\t  Patel" },
    });
    expect(result).toEqual({ status: "accepted", apiMessageId: "wamid.fallback.ok" });
    expect(request).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String(request.mock.calls[0][1]?.body));
    const secondBody = JSON.parse(String(request.mock.calls[1][1]?.body));
    expect(firstBody.template.language.code).toBe("en_US");
    expect(secondBody.template.language.code).toBe("en");
    expect(secondBody.template.components[0].parameters[3].text).toBe("Maple Clinic (Dr. Patel)");
  });
});

describe("Cron notifications HTTP endpoint (#82)", () => {
  it("enforces constant-time Bearer CRON_SECRET auth and returns private non-sensitive counts", async () => {
    const sweep = vi.fn(async () => ({ email: 2, whatsapp: 1 }));
    const unconfigured = createCronNotificationsHandler(sweep, () => undefined);
    expect((await unconfigured(new Request("http://localhost/api/cron/notifications", { method: "POST" }))).status).toBe(503);

    const disabledZero = createCronNotificationsHandler(sweep, () => "0");
    expect((await disabledZero(new Request("http://localhost/api/cron/notifications", {
      method: "POST",
      headers: { authorization: "Bearer 0" },
    }))).status).toBe(503);
    expect(isAuthorizedCronRequest(new Request("http://localhost/api/cron/notifications", { headers: { authorization: "Bearer 0" } }), "0")).toBe(false);

    const handler = createCronNotificationsHandler(sweep, () => "super-secret-cron-token");
    expect(isAuthorizedCronRequest(new Request("http://localhost/api/cron/notifications", { headers: { authorization: "Bearer super-secret-cron-token" } }), "super-secret-cron-token")).toBe(true);
    expect(isAuthorizedCronRequest(new Request("http://localhost/api/cron/notifications", { headers: { authorization: "Bearer short" } }), "super-secret-cron-token")).toBe(false);

    expect((await handler(new Request("http://localhost/api/cron/notifications", { method: "PUT" }))).status).toBe(405);
    expect((await handler(new Request("http://localhost/api/cron/notifications", { method: "POST" }))).status).toBe(401);
    expect((await handler(new Request("http://localhost/api/cron/notifications", { method: "GET", headers: { authorization: "Bearer wrong-token" } }))).status).toBe(401);
    expect(sweep).not.toHaveBeenCalled();

    const okGet = await handler(new Request("http://localhost/api/cron/notifications", {
      method: "GET",
      headers: { authorization: "Bearer super-secret-cron-token" },
    }));
    expect(okGet.status).toBe(200);
    expect(okGet.headers.get("cache-control")).toBe("private, no-store");
    expect(await okGet.json()).toEqual({ ok: true, processed: { email: 2, whatsapp: 1 } });

    const okPost = await handler(new Request("http://localhost/api/cron/notifications", {
      method: "POST",
      headers: { authorization: "Bearer super-secret-cron-token" },
    }));
    expect(okPost.status).toBe(200);
    expect(sweep).toHaveBeenCalledTimes(2);
  });
});
