import "server-only";
import { timingSafeEqual } from "node:crypto";
import { jsonPrivate } from "@/platform/http";
import type { DueNotificationsResult } from "./dispatch";

function activeSecret(secret: string | undefined): string | null {
  const expected = secret?.trim();
  return expected && expected !== "0" ? expected : null;
}

export function isAuthorizedCronRequest(request: Request, secret: string | undefined): boolean {
  const expected = activeSecret(secret);
  if (!expected) return false;
  const header = request.headers.get("authorization");
  if (!header || !header.startsWith("Bearer ")) return false;
  const provided = header.slice("Bearer ".length).trim();
  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");
  if (expectedBytes.length !== providedBytes.length) return false;
  return timingSafeEqual(expectedBytes, providedBytes);
}

export function createCronNotificationsHandler(
  runSweep: () => Promise<DueNotificationsResult>,
  getSecret: () => string | undefined = () => process.env.CRON_SECRET,
) {
  return async (request: Request) => {
    if (request.method !== "GET" && request.method !== "POST") {
      return jsonPrivate({ error: "Method not allowed." }, 405);
    }
    const secret = activeSecret(getSecret());
    if (!secret) {
      return jsonPrivate({ error: "Scheduled dispatch is not configured." }, 503);
    }
    if (!isAuthorizedCronRequest(request, secret)) {
      return jsonPrivate({ error: "Unauthorized." }, 401);
    }
    try {
      const processed = await runSweep();
      return jsonPrivate({ ok: true, processed });
    } catch {
      return jsonPrivate({ error: "Notification dispatch failed." }, 500);
    }
  };
}
