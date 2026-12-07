import "server-only";
import { z } from "zod";
import { sendMetaTemplateMessage } from "./meta-client";

const configSchema = z.object({
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).refine((v) => !/\s/.test(v)),
  WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.0$/),
  WHATSAPP_TEST_PHONE_NUMBER_ID: z.string().regex(/^\d+$/),
  WHATSAPP_TEST_RECIPIENT: z.string().regex(/^\+[1-9]\d{6,14}$/),
  WHATSAPP_TEMPLATE_NAME: z.string().regex(/^[a-z0-9_]+$/),
  WHATSAPP_TEMPLATE_LANGUAGE: z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/),
  // hello_world needs no parameters; an appointment template can take time + timezone.
  WHATSAPP_TEMPLATE_MODE: z.enum(["no_parameters", "appointment"]).default("no_parameters"),
});
export type MetaConfig = z.infer<typeof configSchema>;
export function readWhatsAppConfig(source: Record<string, string | undefined> = process.env): MetaConfig | null {
  if (source.WHATSAPP_ENABLED === undefined || source.WHATSAPP_ENABLED === "false") return null;
  const isVercelPreview = source.VERCEL_ENV === "preview";
  const isVercelProduction = source.VERCEL_ENV === "production";
  const isProductionRuntime = source.NODE_ENV === "production" || process.env.NODE_ENV === "production";
  if (source.WHATSAPP_ENABLED !== "true" || isVercelProduction || (isProductionRuntime && !isVercelPreview)) throw new Error("WhatsApp Phase 1 requires explicit test-only configuration.");
  const result = configSchema.safeParse(source);
  // Never include Zod input values or provider error bodies in diagnostics.
  if (!result.success) throw new Error("Invalid WhatsApp test configuration. See .env.example.");
  return result.data;
}
export type SendResult = { status: "accepted" | "failed" | "uncertain"; apiMessageId?: string; errorCode?: string; retryable?: boolean };
export type WhatsAppSender = { send(visit: { startsAt: Date; timezone: string }, destination?: { to: string; event: "booking_created" | "appointment_cancelled"; cancellationReason?: string; sameDaySlots?: string[]; bookingUrl?: string }): Promise<SendResult> };

export function createMetaWhatsApp(config: MetaConfig, request: typeof fetch = fetch, timeoutMs = 15_000): WhatsAppSender {
  const client = {
    apiVersion: config.WHATSAPP_API_VERSION,
    phoneNumberId: config.WHATSAPP_TEST_PHONE_NUMBER_ID,
    accessToken: config.WHATSAPP_ACCESS_TOKEN,
  };
  return {
    async send(visit) {
      const template: { name: string; language: { code: string }; components?: object[] } = {
        name: config.WHATSAPP_TEMPLATE_NAME,
        language: { code: config.WHATSAPP_TEMPLATE_LANGUAGE },
      };
      if (config.WHATSAPP_TEMPLATE_MODE === "appointment") {
        template.components = [{
          type: "body",
          parameters: [
            { type: "text", text: new Intl.DateTimeFormat("en-GB", { timeZone: visit.timezone, dateStyle: "medium", timeStyle: "short" }).format(visit.startsAt) },
            { type: "text", text: visit.timezone },
          ],
        }];
      }
      return sendMetaTemplateMessage(
        client,
        { messaging_product: "whatsapp", to: config.WHATSAPP_TEST_RECIPIENT.slice(1), type: "template", template },
        request,
        timeoutMs,
      );
    },
  };
}
