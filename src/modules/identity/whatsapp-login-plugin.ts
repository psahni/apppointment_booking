import "server-only";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import type { ApplicationDatabase } from "@/db/connection";
import {
  consumeWhatsAppLoginChallenge,
  createWhatsAppIdentityCrypto,
  readWhatsAppPublicNumber,
  startWhatsAppLoginChallenge,
  WHATSAPP_LOGIN_COOKIE,
} from "./whatsapp-login";

type WhatsAppLoginPluginOptions = {
  baseURL: string;
  bookingDataKey?: string;
  publicNumber?: string | null;
  clock?: () => Date;
};

export function whatsappLoginPlugin(db: ApplicationDatabase, options: WhatsAppLoginPluginOptions) {
  const secureCookie = options.baseURL.startsWith("https:");
  const clock = options.clock ?? (() => new Date());

  function resolveConfig() {
    const publicNumber = options.publicNumber !== undefined ? options.publicNumber : readWhatsAppPublicNumber();
    const key = options.bookingDataKey ?? process.env.BOOKING_DATA_KEY;
    if (!publicNumber || !key) return null;
    try {
      return { publicNumber, crypto: createWhatsAppIdentityCrypto(key) };
    } catch {
      return null;
    }
  }

  function clearChallengeCookie(ctx: { setCookie: (name: string, value: string, attributes?: Record<string, unknown>) => void }) {
    ctx.setCookie(WHATSAPP_LOGIN_COOKIE, "", {
      httpOnly: true,
      sameSite: "lax",
      path: "/api/auth/patient",
      maxAge: 0,
      secure: secureCookie,
    });
  }

  return {
    id: "nuvortiq-whatsapp-login",
    endpoints: {
      startWhatsAppLogin: createAuthEndpoint("/whatsapp/start", {
        method: "POST",
        body: z.object({}).strict(),
      }, async (ctx) => {
        const config = resolveConfig();
        if (!config) {
          throw new APIError("SERVICE_UNAVAILABLE", { message: "WhatsApp sign-in is not available right now." });
        }
        const challenge = await startWhatsAppLoginChallenge(db, config.crypto, config.publicNumber, clock);
        ctx.setCookie(WHATSAPP_LOGIN_COOKIE, challenge.browserToken, {
          httpOnly: true,
          sameSite: "lax",
          path: "/api/auth/patient",
          maxAge: 300,
          secure: secureCookie,
        });
        return ctx.json({
          code: challenge.code,
          whatsappUrl: challenge.whatsappUrl,
          qrSvg: challenge.qrSvg,
          expiresAt: challenge.expiresAt,
        });
      }),
      pollWhatsAppLogin: createAuthEndpoint("/whatsapp/poll", {
        method: "POST",
        body: z.object({}).strict(),
      }, async (ctx) => {
        const config = resolveConfig();
        if (!config) {
          throw new APIError("SERVICE_UNAVAILABLE", { message: "WhatsApp sign-in is not available right now." });
        }
        const browserToken = ctx.getCookie(WHATSAPP_LOGIN_COOKIE);
        if (!browserToken) {
          return ctx.json({ status: "expired" });
        }
        const result = await consumeWhatsAppLoginChallenge(db, config.crypto, browserToken, clock());
        if (result.status === "expired") {
          clearChallengeCookie(ctx);
          return ctx.json({ status: "expired" });
        }
        if (result.status === "pending") {
          return ctx.json({ status: "pending" });
        }
        const session = await ctx.context.internalAdapter.createSession(result.user.id);
        if (!session) {
          clearChallengeCookie(ctx);
          throw new APIError("INTERNAL_SERVER_ERROR", { message: "Unable to create patient session." });
        }
        await setSessionCookie(ctx, { session, user: result.user });
        clearChallengeCookie(ctx);
        return ctx.json({ status: "authenticated" });
      }),
    },
  } satisfies BetterAuthPlugin;
}
