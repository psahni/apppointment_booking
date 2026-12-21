import "server-only";
import { z } from "zod";
import type { SendResult } from "./meta";

export const metaErrorSchema = z.object({
  error: z.object({ code: z.number().int().nonnegative(), error_subcode: z.number().int().nonnegative().optional() }),
});

const metaMessageIdSchema = z.object({
  messages: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9._=+\/-]{1,512}$/) })).min(1),
});

export type MetaRequestConfig = {
  apiVersion: string;
  phoneNumberId: string;
  accessToken: string;
};

export async function postMetaMessage(
  config: MetaRequestConfig,
  payload: object,
  request: typeof fetch = fetch,
  timeoutMs = 8_000,
) {
  const response = await request(
    `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`,
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${config.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const data: unknown = await response.json().catch(() => null);
  return { response, data };
}

export async function sendMetaTemplateMessage(
  config: MetaRequestConfig,
  payload: object,
  request: typeof fetch = fetch,
  timeoutMs = 8_000,
): Promise<SendResult> {
  try {
    const { response, data } = await postMetaMessage(config, payload, request, timeoutMs);
    if (response.ok) {
      const parsed = metaMessageIdSchema.safeParse(data);
      return parsed.success ? { status: "accepted", apiMessageId: parsed.data.messages[0].id } : { status: "uncertain", errorCode: "INVALID_RESPONSE" };
    }
    const parsed = metaErrorSchema.safeParse(data);
    const errorCode = parsed.success ? `META_${parsed.data.error.code}` : `HTTP_${response.status}`;
    // Only explicit 429 rate limits retry automatically; timeouts/5xx remain uncertain because Meta lacks exactly-once sends.
    return response.status >= 400 && response.status < 500
      ? { status: "failed", errorCode, retryable: response.status === 429 }
      : { status: "uncertain", errorCode };
  } catch {
    return { status: "uncertain", errorCode: "NETWORK_OR_TIMEOUT" };
  }
}

function fallbackTemplateLanguage(code: string): string | null {
  if (code.includes("_")) return code.split("_")[0];
  if (code === "en") return "en_US";
  return null;
}

export async function sendMetaTemplateWithLanguageFallback(
  config: MetaRequestConfig,
  buildPayload: (languageCode: string) => object,
  languageCode: string,
  request: typeof fetch = fetch,
  timeoutMs = 8_000,
): Promise<SendResult> {
  const primary = await sendMetaTemplateMessage(config, buildPayload(languageCode), request, timeoutMs);
  // META_132001 rejects missing template translations before delivery (e.g. hello_world uses en_US while custom templates use en).
  if (primary.status === "failed" && primary.errorCode === "META_132001") {
    const fallback = fallbackTemplateLanguage(languageCode);
    if (fallback && fallback !== languageCode) {
      return sendMetaTemplateMessage(config, buildPayload(fallback), request, timeoutMs);
    }
  }
  return primary;
}
