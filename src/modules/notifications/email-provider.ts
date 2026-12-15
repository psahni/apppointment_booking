import "server-only";
import { resolveTestAuthMode } from "@/modules/identity/test-mode";

export type OutgoingEmail = { to: string; subject: string; text: string; html: string; idempotencyKey?: string };
export type EmailSendResult = { status: "accepted" | "failed" | "uncertain" | "suppressed"; providerMessageId?: string; errorCode?: string; retryable?: boolean };
export type EmailSender = { send(message: OutgoingEmail): Promise<EmailSendResult> };

export function emailDeliveryEnabled(source: Record<string, string | undefined> = process.env) {
  if (source.LOCAL_AUTH_EMAIL_PREVIEW === "true") return false;
  // On by default unless explicitly disabled (or legacy EMAIL_DELIEVERY_ON is "false" when EMAIL_DELIVERY_ON is unset).
  if (source.EMAIL_DELIVERY_ON === "false") return false;
  if (source.EMAIL_DELIVERY_ON === undefined && source.EMAIL_DELIEVERY_ON === "false") return false;
  return true;
}

export function localEmailPreviewEnabled(source: Record<string, string | undefined> = process.env) {
  if (source.LOCAL_AUTH_EMAIL_PREVIEW !== "true") return false;
  if (source.VERCEL_ENV === "production" || source.VERCEL_ENV === "preview") return false;
  const runtime = source.NODE_ENV ?? process.env.NODE_ENV ?? "development";
  if (!["development", "test"].includes(runtime)) return false;
  try {
    return resolveTestAuthMode(true, source.APP_URL ?? "http://localhost:3000");
  } catch {
    return false;
  }
}

export function appointmentEmailQueueEnabled(source: Record<string, string | undefined> = process.env) {
  return emailDeliveryEnabled(source) || localEmailPreviewEnabled(source);
}

export function resendDeliveryReady(source: Record<string, string | undefined> = process.env) {
  return emailDeliveryEnabled(source) && readResendConfig(source) !== null;
}

export function appointmentEmailRecipient(recipient: string, source: Record<string, string | undefined> = process.env) {
  const override = source.PREVIEW_EMAIL_OVERRIDE?.trim();
  const normalized = recipient.trim().toLowerCase();
  return source.VERCEL_ENV === "preview" && override && normalized.endsWith("@mapleclinic.example")
    ? override
    : recipient;
}

export function readResendConfig(source: Record<string, string | undefined> = process.env) {
  const apiKey = source.RESEND_API_KEY?.trim(), from = source.EMAIL_FROM?.trim();
  return apiKey && from ? { apiKey, from } : null;
}

export function createResendEmailSender(source: Record<string, string | undefined> = process.env, request: typeof fetch = fetch): EmailSender {
  return { async send(message) {
    if (!emailDeliveryEnabled(source)) return { status: "suppressed", errorCode: "EMAIL_DELIVERY_DISABLED" };
    const config = readResendConfig(source);
    if (!config) return { status: "failed", errorCode: "EMAIL_PROVIDER_NOT_CONFIGURED" };
    try {
      const response = await request("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json",
          ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey } : {}) },
        body: JSON.stringify({ from: config.from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) return { status: "failed", errorCode: response.status === 429 ? "RESEND_RATE_LIMIT" : response.status >= 500 ? "RESEND_TEMPORARY_FAILURE" : "RESEND_REJECTED", retryable: response.status === 429 || response.status >= 500 };
      const body: unknown = await response.json().catch(() => null);
      const id = body && typeof body === "object" && "id" in body && typeof body.id === "string" ? body.id : undefined;
      return id ? { status: "accepted", providerMessageId: id } : { status: "uncertain", errorCode: "RESEND_RESPONSE_UNCONFIRMED" };
    } catch {
      // A timeout may happen after Resend accepted the email. The caller records uncertainty.
      return { status: "uncertain", errorCode: "RESEND_REQUEST_INTERRUPTED" };
    }
  } };
}

export function escapeEmailHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}
