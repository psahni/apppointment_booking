import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { ApplicationDatabase } from "@/db/connection";
import { notifications, whatsappReplyEvents } from "@/db/schema/notifications";

const TOKEN_EXPIRY_ERROR_CODES = new Set(["META_190", "HTTP_401"]);
const EXPIRY_WARNING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type WhatsAppTokenHealth =
  | { state: "ok" }
  | { state: "expired"; source: "provider_error"; errorCode: "META_190" | "HTTP_401"; detectedAt: Date }
  | { state: "expired"; source: "configured_expiry"; expiresAt: Date }
  | { state: "expiring_soon"; source: "configured_expiry"; expiresAt: Date; daysRemaining: number };

export type WhatsAppAttemptSample = {
  status: string;
  errorCode: string | null;
  at: Date;
};

function parseConfiguredExpiry(raw: string | undefined): Date | null {
  const value = raw?.trim();
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value;
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

export function evaluateWhatsAppTokenHealth(input: {
  latestNotification?: WhatsAppAttemptSample | null;
  latestReply?: WhatsAppAttemptSample | null;
  configuredExpiresAt?: string;
  now?: Date;
}): WhatsAppTokenHealth {
  const now = input.now ?? new Date();
  const candidates = [input.latestNotification, input.latestReply].filter(
    (item): item is WhatsAppAttemptSample => Boolean(item),
  );
  candidates.sort((a, b) => b.at.getTime() - a.at.getTime());
  const latest = candidates[0];

  if (latest && latest.status === "failed" && latest.errorCode && TOKEN_EXPIRY_ERROR_CODES.has(latest.errorCode)) {
    return {
      state: "expired",
      source: "provider_error",
      errorCode: latest.errorCode as "META_190" | "HTTP_401",
      detectedAt: latest.at,
    };
  }

  const expiresAt = parseConfiguredExpiry(input.configuredExpiresAt);
  if (expiresAt) {
    const remainingMs = expiresAt.getTime() - now.getTime();
    if (remainingMs <= 0) {
      return { state: "expired", source: "configured_expiry", expiresAt };
    }
    if (remainingMs <= EXPIRY_WARNING_WINDOW_MS) {
      return {
        state: "expiring_soon",
        source: "configured_expiry",
        expiresAt,
        daysRemaining: Math.max(1, Math.ceil(remainingMs / DAY_MS)),
      };
    }
  }

  return { state: "ok" };
}

export async function readWhatsAppTokenHealth(
  db: ApplicationDatabase,
  source: Record<string, string | undefined> = process.env,
  now = new Date(),
): Promise<WhatsAppTokenHealth> {
  const [latestNotificationRows, latestReplyRows] = await Promise.all([
    db.select({ status: notifications.status, errorCode: notifications.errorCode, at: notifications.updatedAt })
      .from(notifications)
      .where(and(eq(notifications.channel, "whatsapp"), inArray(notifications.status, ["accepted", "failed"])))
      .orderBy(desc(notifications.updatedAt), desc(notifications.id))
      .limit(1),
    db.select({ status: whatsappReplyEvents.status, errorCode: whatsappReplyEvents.errorCode, at: whatsappReplyEvents.createdAt })
      .from(whatsappReplyEvents)
      .where(inArray(whatsappReplyEvents.status, ["accepted", "failed"]))
      .orderBy(desc(whatsappReplyEvents.createdAt), desc(whatsappReplyEvents.id))
      .limit(1),
  ]);

  return evaluateWhatsAppTokenHealth({
    latestNotification: latestNotificationRows[0] ?? null,
    latestReply: latestReplyRows[0] ?? null,
    configuredExpiresAt: source.WHATSAPP_TOKEN_EXPIRES_AT,
    now,
  });
}
