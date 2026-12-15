import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { appointmentEmailQueueEnabled, appointmentEmailRecipient, createResendEmailSender, emailDeliveryEnabled, escapeEmailHtml, localEmailPreviewEnabled, readResendConfig, resendDeliveryReady } from "@/modules/notifications/email-provider";
import { patientCodesAvailable } from "@/modules/identity/patient-http";
import { createLocalPreviewEmailSender } from "@/platform/local-auth-mailer";
import { createResendAuthMailer } from "@/platform/resend-auth-mailer";

describe("Resend email provider", () => {
  const message = { to: "patient@example.test", subject: "Appointment confirmed", text: "Confirmed", html: "<p>Confirmed</p>", idempotencyKey: "appointment-booking_created-id" };
  const baseAuthEnv = {
    APP_URL: "http://localhost:3000",
    DATABASE_URL: "postgresql://user:pass@127.0.0.1:54329/db",
    PATIENT_AUTH_SECRET: "p".repeat(48),
    STAFF_AUTH_SECRET: "s".repeat(48),
  };

  it("enables email delivery by default unless local preview or explicit off switch is set", () => {
    expect(emailDeliveryEnabled({})).toBe(true);
    expect(emailDeliveryEnabled({ EMAIL_DELIVERY_ON: "true" })).toBe(true);
    expect(emailDeliveryEnabled({ EMAIL_DELIVERY_ON: "false" })).toBe(false);
    expect(emailDeliveryEnabled({ EMAIL_DELIEVERY_ON: "false" })).toBe(false);
    expect(emailDeliveryEnabled({ EMAIL_DELIVERY_ON: "true", EMAIL_DELIEVERY_ON: "false" })).toBe(true);
    expect(emailDeliveryEnabled({ LOCAL_AUTH_EMAIL_PREVIEW: "true" })).toBe(false);
    expect(emailDeliveryEnabled({ LOCAL_AUTH_EMAIL_PREVIEW: "true", EMAIL_DELIVERY_ON: "true" })).toBe(false);
    expect(readResendConfig({ RESEND_API_KEY: "re_test", EMAIL_FROM: "Clinic <clinic@example.test>" })).toEqual({ apiKey: "re_test", from: "Clinic <clinic@example.test>" });
    expect(readResendConfig({ RESEND_API_KEY: "re_test" })).toBeNull();
    expect(resendDeliveryReady({ RESEND_API_KEY: "re_test", EMAIL_FROM: "Clinic <clinic@example.test>" })).toBe(true);
    expect(resendDeliveryReady({ RESEND_API_KEY: "re_test", EMAIL_FROM: "Clinic <clinic@example.test>", LOCAL_AUTH_EMAIL_PREVIEW: "true" })).toBe(false);
    expect(resendDeliveryReady({ RESEND_API_KEY: "re_test", EMAIL_FROM: "Clinic <clinic@example.test>", EMAIL_DELIVERY_ON: "false" })).toBe(false);
    expect(resendDeliveryReady({})).toBe(false);
  });

  it("allows patient OTP requests for real email, local preview, test mode, or demo mode only", () => {
    expect(patientCodesAvailable(baseAuthEnv)).toBe(false);
    expect(patientCodesAvailable({ ...baseAuthEnv, RESEND_API_KEY: "re_test", EMAIL_FROM: "Clinic <clinic@example.test>" })).toBe(true);
    expect(patientCodesAvailable({ ...baseAuthEnv, LOCAL_AUTH_EMAIL_PREVIEW: "true" })).toBe(true);
    expect(patientCodesAvailable({ ...baseAuthEnv, AUTH_TEST_MODE: "true" })).toBe(true);
    expect(patientCodesAvailable({ ...baseAuthEnv, RESEND_API_KEY: "re_test", EMAIL_FROM: "Clinic <clinic@example.test>", EMAIL_DELIVERY_ON: "false" })).toBe(false);
    expect(patientCodesAvailable({ ...baseAuthEnv, RESEND_API_KEY: "re_test" })).toBe(false);
  });

  it("routes demo appointment emails to PREVIEW_EMAIL_OVERRIDE only in Vercel Preview when configured", () => {
    const preview = { VERCEL_ENV: "preview", PREVIEW_EMAIL_OVERRIDE: "preview-inbox@example.test" };
    expect(appointmentEmailRecipient("prashant@mapleclinic.example", preview)).toBe("preview-inbox@example.test");
    expect(appointmentEmailRecipient(" HELLO@MAPLECLINIC.EXAMPLE ", preview)).toBe("preview-inbox@example.test");
    expect(appointmentEmailRecipient("prashant@mapleclinic.example", { VERCEL_ENV: "preview" })).toBe("prashant@mapleclinic.example");
    expect(appointmentEmailRecipient("patient@example.test", preview)).toBe("patient@example.test");
    expect(appointmentEmailRecipient("prashant@mapleclinic.example", { ...preview, VERCEL_ENV: "production" })).toBe("prashant@mapleclinic.example");
    expect(appointmentEmailRecipient("prashant@mapleclinic.example", {})).toBe("prashant@mapleclinic.example");
  });

  it("sends through the Resend API with an idempotency key and returns only its message ID", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "email_synthetic" }));
    const sender = createResendEmailSender({ EMAIL_DELIVERY_ON: "true", RESEND_API_KEY: "re_synthetic", EMAIL_FROM: "Clinic <clinic@example.test>" }, request);
    await expect(sender.send(message)).resolves.toEqual({ status: "accepted", providerMessageId: "email_synthetic" });
    expect(request).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({
      method: "POST", headers: expect.objectContaining({ Authorization: "Bearer re_synthetic", "Idempotency-Key": message.idempotencyKey }),
      body: JSON.stringify({ from: "Clinic <clinic@example.test>", to: [message.to], subject: message.subject, text: message.text, html: message.html }),
    }));
  });

  it("does not call Resend when disabled and classifies failures without exposing responses", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("private provider response", { status: 503 }));
    const disabled = createResendEmailSender({ EMAIL_DELIVERY_ON: "false", RESEND_API_KEY: "re_synthetic", EMAIL_FROM: "Clinic <clinic@example.test>" }, request);
    await expect(disabled.send(message)).resolves.toEqual({ status: "suppressed", errorCode: "EMAIL_DELIVERY_DISABLED" });
    expect(request).not.toHaveBeenCalled();
    const enabled = createResendEmailSender({ EMAIL_DELIVERY_ON: "true", RESEND_API_KEY: "re_synthetic", EMAIL_FROM: "Clinic <clinic@example.test>" }, request);
    await expect(enabled.send(message)).resolves.toEqual({ status: "failed", errorCode: "RESEND_TEMPORARY_FAILURE", retryable: true });
  });

  it("escapes appointment content before placing it in HTML", () => {
    expect(escapeEmailHtml(`<Clinic & "care">`)).toBe("&lt;Clinic &amp; &quot;care&quot;&gt;");
  });

  it("delivers generated patient and staff verification codes without logging them", async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ id: "email_otp_test" }));
    const mailer = createResendAuthMailer({ EMAIL_DELIVERY_ON: "true", RESEND_API_KEY: "re_synthetic", EMAIL_FROM: "Clinic <clinic@example.test>" }, request);
    await mailer.sendPatientLoginCode({ email: "patient@example.test", code: "123456" });
    await mailer.sendStaffLoginCode({ email: "staff@example.test", code: "654321" });
    const first = JSON.parse(String(request.mock.calls[0][1]?.body));
    const second = JSON.parse(String(request.mock.calls[1][1]?.body));
    expect(first).toMatchObject({ to: ["patient@example.test"], subject: "Patient sign-in code", text: expect.stringContaining("123456") });
    expect(second).toMatchObject({ to: ["staff@example.test"], subject: "Clinic staff sign-in code", text: expect.stringContaining("654321") });
    expect(JSON.stringify(request.mock.calls)).not.toContain("console");
  });

  it("returns a generic login delivery failure without provider details", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("private provider response", { status: 401 }));
    const mailer = createResendAuthMailer({ EMAIL_DELIVERY_ON: "true", RESEND_API_KEY: "re_synthetic", EMAIL_FROM: "Clinic <clinic@example.test>" }, request);
    await expect(mailer.sendPatientLoginCode({ email: "patient@example.test", code: "123456" })).rejects.toThrow("Email delivery failed. Please request a new code and try again.");
  });

  it("enables local appointment email preview only on localhost in development/test and logs to email-preview.log", async () => {
    expect(localEmailPreviewEnabled({ LOCAL_AUTH_EMAIL_PREVIEW: "true", APP_URL: "http://localhost:3000" })).toBe(true);
    expect(localEmailPreviewEnabled({ LOCAL_AUTH_EMAIL_PREVIEW: "true", APP_URL: "https://preview.example.test" })).toBe(false);
    expect(localEmailPreviewEnabled({ LOCAL_AUTH_EMAIL_PREVIEW: "true", APP_URL: "http://localhost:3000", NODE_ENV: "production" })).toBe(false);
    expect(localEmailPreviewEnabled({ LOCAL_AUTH_EMAIL_PREVIEW: "true", APP_URL: "http://localhost:3000", VERCEL_ENV: "preview" })).toBe(false);
    expect(appointmentEmailQueueEnabled({ LOCAL_AUTH_EMAIL_PREVIEW: "true", APP_URL: "http://localhost:3000" })).toBe(true);
    expect(appointmentEmailQueueEnabled({ EMAIL_DELIVERY_ON: "false", APP_URL: "http://localhost:3000" })).toBe(false);

    const dir = await mkdtemp(join(tmpdir(), "nuvortiq-email-preview-"));
    try {
      const sender = createLocalPreviewEmailSender(dir);
      await expect(sender.send(message)).resolves.toEqual({ status: "suppressed", errorCode: "LOCAL_EMAIL_PREVIEW" });
      const logged = JSON.parse((await readFile(join(dir, "email-preview.log"), "utf8")).trim());
      expect(logged).toMatchObject({
        event: "appointment_email_simulated",
        delivery: "simulated email — not sent",
        to: message.to,
        subject: message.subject,
        body: message.text,
        idempotencyKey: message.idempotencyKey,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
