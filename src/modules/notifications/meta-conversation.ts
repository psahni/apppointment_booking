import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { SendResult, WhatsAppSender } from "./meta";
import { metaErrorSchema, postMetaMessage, sendMetaTemplateWithLanguageFallback } from "./meta-client";

const configSchema = z.object({
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).refine((value) => !/\s/.test(value)),
  WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.0$/),
  WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d+$/),
  WHATSAPP_APP_SECRET: z.string().min(1),
  WHATSAPP_VERIFY_TOKEN: z.string().min(16),
  WHATSAPP_CANCELLATION_TEMPLATE_NAME: z.string().regex(/^[a-z0-9_]+$/).default("appointment_cancelled"),
  WHATSAPP_TEMPLATE_LANGUAGE: z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/).default("en_US"),
});
export type ConversationMetaConfig = z.infer<typeof configSchema>;

export function readConversationMetaConfig(source: Record<string, string | undefined> = process.env): ConversationMetaConfig | null {
  if (source.WHATSAPP_CONVERSATION_ENABLED !== "true") return null;
  const parsed = configSchema.safeParse(source);
  if (!parsed.success) throw new Error("Invalid WhatsApp conversation configuration. See .env.example.");
  return parsed.data;
}

export function verifyMetaSignature(rawBody: string, signature: string | null, appSecret: string) {
  if (!signature || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const received = Buffer.from(signature.slice(7), "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export type ConversationMessage =
  | { type: "text"; body: string }
  | { type: "buttons"; body: string; buttons: { id: string; title: string }[] }
  | { type: "list"; body: string; button: string; section: string; rows: { id: string; title: string; description?: string }[] };

export type ConversationSender = { send(to: string, message: ConversationMessage): Promise<void> };

export class MetaConversationSendError extends Error {
  constructor(readonly httpStatus: number, readonly providerCode?: number, readonly providerSubcode?: number) {
    super(httpStatus === 429 ? "META_RATE_LIMIT" : httpStatus >= 500 ? "META_TEMPORARY_FAILURE" : "META_REJECTED_MESSAGE");
  }
}

function conversationMetaClient(config: ConversationMetaConfig) {
  return {
    apiVersion: config.WHATSAPP_API_VERSION,
    phoneNumberId: config.WHATSAPP_PHONE_NUMBER_ID,
    accessToken: config.WHATSAPP_ACCESS_TOKEN,
  };
}

export function createMetaConversationSender(config: ConversationMetaConfig, request: typeof fetch = fetch, timeoutMs = 8_000): ConversationSender {
  const client = conversationMetaClient(config);
  return {
    async send(to, message) {
      const interactive = message.type === "buttons" ? {
        type: "button", body: { text: message.body }, action: { buttons: message.buttons.slice(0, 3).map((button) => ({ type: "reply", reply: button })) },
      } : message.type === "list" ? {
        type: "list", body: { text: message.body }, action: { button: message.button, sections: [{ title: message.section, rows: message.rows.slice(0, 10) }] },
      } : undefined;
      const payload = message.type === "text"
        ? { messaging_product: "whatsapp", to: to.replace(/^\+/, ""), type: "text", text: { body: message.body } }
        : { messaging_product: "whatsapp", to: to.replace(/^\+/, ""), type: "interactive", interactive };
      const { response, data } = await postMetaMessage(client, payload, request, timeoutMs);
      if (!response.ok) {
        const rejected = metaErrorSchema.safeParse(data);
        const providerError = rejected.success ? rejected.data.error : undefined;
        throw new MetaConversationSendError(response.status, providerError?.code, providerError?.error_subcode);
      }
    },
  };
}

export function createMetaCancellationSender(config: ConversationMetaConfig, request: typeof fetch = fetch, timeoutMs = 8_000): WhatsAppSender {
  const client = conversationMetaClient(config);
  return {
    async send(visit, destination): Promise<SendResult> {
      if (!destination || !destination.to || destination.event !== "appointment_cancelled") return { status: "failed", errorCode: "UNSUPPORTED_NOTIFICATION_EVENT" };
      const when = new Intl.DateTimeFormat("en-GB", { timeZone: visit.timezone, dateStyle: "medium", timeStyle: "short" }).format(visit.startsAt);
      return sendMetaTemplateWithLanguageFallback(
        client,
        (languageCode) => ({
          messaging_product: "whatsapp",
          to: destination.to!.replace(/^\+/, ""),
          type: "template",
          template: {
            name: config.WHATSAPP_CANCELLATION_TEMPLATE_NAME,
            language: { code: languageCode },
            components: [{
              type: "body",
              parameters: [
                { type: "text", text: when },
                { type: "text", text: visit.timezone },
                { type: "text", text: destination.cancellationReason ?? "Cancelled at your request." },
                { type: "text", text: destination.sameDaySlots?.length ? destination.sameDaySlots.join(", ") : "No same-day slots are available." },
                { type: "text", text: destination.bookingUrl ?? "Open the clinic booking page to choose another date." },
              ],
            }],
          },
        }),
        config.WHATSAPP_TEMPLATE_LANGUAGE,
        request,
        timeoutMs,
      );
    },
  };
}

export const metaWebhookEnvelope = z.object({
  entry: z.array(z.object({ changes: z.array(z.object({ value: z.object({
    messages: z.array(z.object({
      id: z.string().min(1).max(512), from: z.string().regex(/^\d{7,15}$/),
      type: z.string().max(64).optional(),
      text: z.object({ body: z.string().max(4096) }).optional(),
      interactive: z.object({ button_reply: z.object({ id: z.string().max(256) }).optional(), list_reply: z.object({ id: z.string().max(256) }).optional() }).optional(),
    }).passthrough()).optional(),
  }).passthrough() }).passthrough()) }).passthrough()) }).passthrough();

export type IncomingWhatsAppReply = {
  id: string;
  phone: string;
  text: string;
  unsupported?: true;
};

export function incomingReplies(payload: unknown): IncomingWhatsAppReply[] {
  const parsed = metaWebhookEnvelope.safeParse(payload);
  if (!parsed.success) return [];
  const replies: IncomingWhatsAppReply[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      for (const message of change.value.messages ?? []) {
        const text = message.text?.body ?? message.interactive?.button_reply?.id ?? message.interactive?.list_reply?.id ?? "";
        if (text.trim().length > 0) {
          replies.push({ id: message.id, phone: `+${message.from}`, text });
        } else if (message.type && message.type !== "text" && message.type !== "interactive") {
          replies.push({ id: message.id, phone: `+${message.from}`, text: "", unsupported: true });
        }
      }
    }
  }
  return replies;
}
