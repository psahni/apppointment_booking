import { describe, expect, it } from "vitest";
import { evaluateWhatsAppTokenHealth } from "@/modules/notifications/token-health";

describe("WhatsApp token health evaluation", () => {
  const now = new Date("2026-12-10T12:00:00Z");

  it("returns ok when there are no failures and no configured expiry", () => {
    expect(evaluateWhatsAppTokenHealth({ now })).toEqual({ state: "ok" });
  });

  it("detects META_190 and HTTP_401 on the latest notification or chat reply", () => {
    const at = new Date("2026-12-10T11:30:00Z");
    expect(evaluateWhatsAppTokenHealth({
      latestNotification: { status: "failed", errorCode: "META_190", at },
      now,
    })).toEqual({ state: "expired", source: "provider_error", errorCode: "META_190", detectedAt: at });

    expect(evaluateWhatsAppTokenHealth({
      latestReply: { status: "failed", errorCode: "HTTP_401", at },
      now,
    })).toEqual({ state: "expired", source: "provider_error", errorCode: "HTTP_401", detectedAt: at });
  });

  it("clears automatically once a newer notification or chat reply succeeds", () => {
    const failedAt = new Date("2026-12-10T10:00:00Z");
    const acceptedAt = new Date("2026-12-10T10:15:00Z");

    expect(evaluateWhatsAppTokenHealth({
      latestReply: { status: "failed", errorCode: "META_190", at: failedAt },
      latestNotification: { status: "accepted", errorCode: null, at: acceptedAt },
      now,
    })).toEqual({ state: "ok" });

    expect(evaluateWhatsAppTokenHealth({
      latestNotification: { status: "failed", errorCode: "META_190", at: failedAt },
      latestReply: { status: "accepted", errorCode: null, at: acceptedAt },
      now,
    })).toEqual({ state: "ok" });
  });

  it("ignores non-token failures such as rate limits", () => {
    expect(evaluateWhatsAppTokenHealth({
      latestNotification: { status: "failed", errorCode: "META_130429", at: now },
      latestReply: { status: "failed", errorCode: "NETWORK_OR_TIMEOUT", at: now },
      now,
    })).toEqual({ state: "ok" });
  });

  it("warns when WHATSAPP_TOKEN_EXPIRES_AT is within 7 days or past, and ignores invalid values", () => {
    expect(evaluateWhatsAppTokenHealth({ configuredExpiresAt: "2026-12-14", now })).toEqual({
      state: "expiring_soon",
      source: "configured_expiry",
      expiresAt: new Date("2026-12-14T00:00:00Z"),
      daysRemaining: 4,
    });
    expect(evaluateWhatsAppTokenHealth({ configuredExpiresAt: "2026-12-09", now })).toEqual({
      state: "expired",
      source: "configured_expiry",
      expiresAt: new Date("2026-12-09T00:00:00Z"),
    });
    expect(evaluateWhatsAppTokenHealth({ configuredExpiresAt: "2027-01-15", now })).toEqual({ state: "ok" });
    expect(evaluateWhatsAppTokenHealth({ configuredExpiresAt: "not-a-date", now })).toEqual({ state: "ok" });
  });
});
