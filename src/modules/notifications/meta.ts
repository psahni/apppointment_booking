import "server-only";
import { z } from "zod";
import { E164_PHONE_REGEX } from "@/modules/booking/models";
import { sendMetaTemplateMessage } from "./meta-client";
import { isReminderEvent, reminderLeadLabel } from "./reminders";

export function isE164Phone(value: string): boolean {
  return E164_PHONE_REGEX.test(value);
}

const sharedConfigSchema = {
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).refine((v) => !/\s/.test(v)),
  WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.0$/),
  WHATSAPP_TEMPLATE_NAME: z.string().regex(/^[a-z0-9_]+$/),
  WHATSAPP_TEMPLATE_LANGUAGE: z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/),
  // hello_world needs no parameters; an appointment template can take time + timezone.
  WHATSAPP_TEMPLATE_MODE: z.enum(["no_parameters", "appointment"]).default("no_parameters"),
};

const testConfigSchema = z.object({
  ...sharedConfigSchema,
  WHATSAPP_TEST_PHONE_NUMBER_ID: z.string().regex(/^\d+$/).optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d+$/).optional(),
  WHATSAPP_TEST_RECIPIENT: z.string().regex(E164_PHONE_REGEX),
}).refine((data) => Boolean(data.WHATSAPP_TEST_PHONE_NUMBER_ID || data.WHATSAPP_PHONE_NUMBER_ID));

const dynamicConfigSchema = z.object({
  ...sharedConfigSchema,
  WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d+$/),
});

export type MetaConfig = {
  recipientMode: "test" | "dynamic";
  phoneNumberId: string;
  fixedRecipient?: string;
  WHATSAPP_ACCESS_TOKEN: string;
  WHATSAPP_API_VERSION: string;
  WHATSAPP_TEMPLATE_NAME: string;
  WHATSAPP_TEMPLATE_LANGUAGE: string;
  WHATSAPP_TEMPLATE_MODE: "no_parameters" | "appointment";
};

function isProductionEnvironment(source: Record<string, string | undefined>): boolean {
  const isVercelPreview = source.VERCEL_ENV === "preview";
  const isVercelProduction = source.VERCEL_ENV === "production";
  const isProductionRuntime = source.NODE_ENV === "production" || process.env.NODE_ENV === "production";
  return isVercelProduction || (isProductionRuntime && !isVercelPreview);
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function readWhatsAppConfig(source: Record<string, string | undefined> = process.env): MetaConfig | null {
  if (source.WHATSAPP_ENABLED === undefined || source.WHATSAPP_ENABLED === "false") return null;
  if (source.WHATSAPP_ENABLED !== "true") throw new Error("WhatsApp configuration requires WHATSAPP_ENABLED to be true or false (test-only or dynamic mode).");

  const isProduction = isProductionEnvironment(source);
  const fixedRecipient = nonEmpty(source.WHATSAPP_TEST_RECIPIENT);

  if (fixedRecipient) {
    if (isProduction) throw new Error("WhatsApp Phase 1 requires explicit test-only configuration.");
    const result = testConfigSchema.safeParse({
      ...source,
      WHATSAPP_TEST_PHONE_NUMBER_ID: nonEmpty(source.WHATSAPP_TEST_PHONE_NUMBER_ID),
      WHATSAPP_PHONE_NUMBER_ID: nonEmpty(source.WHATSAPP_PHONE_NUMBER_ID),
      WHATSAPP_TEST_RECIPIENT: fixedRecipient,
    });
    // Never include Zod input values or provider error bodies in diagnostics.
    if (!result.success) throw new Error("Invalid WhatsApp test configuration. See .env.example.");
    return {
      ...result.data,
      recipientMode: "test",
      phoneNumberId: (result.data.WHATSAPP_TEST_PHONE_NUMBER_ID ?? result.data.WHATSAPP_PHONE_NUMBER_ID)!,
      fixedRecipient: result.data.WHATSAPP_TEST_RECIPIENT,
    };
  }

  const result = dynamicConfigSchema.safeParse({
    ...source,
    WHATSAPP_PHONE_NUMBER_ID: nonEmpty(source.WHATSAPP_PHONE_NUMBER_ID),
  });
  // Never include Zod input values or provider error bodies in diagnostics.
  if (!result.success) throw new Error("Invalid WhatsApp dynamic configuration. See .env.example.");
  return {
    ...result.data,
    recipientMode: "dynamic",
    phoneNumberId: result.data.WHATSAPP_PHONE_NUMBER_ID,
  };
}

export function usesDynamicWhatsAppRecipient(source: Record<string, string | undefined> = process.env): boolean {
  try {
    const config = readWhatsAppConfig(source);
    return config !== null && config.recipientMode === "dynamic" && !config.fixedRecipient;
  } catch {
    return false;
  }
}

export type SendResult = { status: "accepted" | "failed" | "uncertain"; apiMessageId?: string; errorCode?: string; retryable?: boolean };
export type WhatsAppSenderDestination = {
  to?: string;
  event: "booking_created" | "appointment_cancelled" | "reminder_24h" | "reminder_2h";
  cancellationReason?: string;
  sameDaySlots?: string[];
  bookingUrl?: string;
  clinic?: { clinicName: string; doctorName: string };
};
export type WhatsAppSender = { send(visit: { startsAt: Date; timezone: string }, destination?: WhatsAppSenderDestination): Promise<SendResult> };

export function createMetaWhatsApp(config: MetaConfig, request: typeof fetch = fetch, timeoutMs = 15_000): WhatsAppSender {
  const client = {
    apiVersion: config.WHATSAPP_API_VERSION,
    phoneNumberId: config.phoneNumberId,
    accessToken: config.WHATSAPP_ACCESS_TOKEN,
  };
  return {
    async send(visit, destination) {
      const recipient = config.fixedRecipient ?? destination?.to;
      if (!recipient || !isE164Phone(recipient)) {
        return { status: "failed", errorCode: "INVALID_WHATSAPP_RECIPIENT", retryable: false };
      }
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
        { messaging_product: "whatsapp", to: recipient.slice(1), type: "template", template },
        request,
        timeoutMs,
      );
    },
  };
}

function sanitizeTemplateParameter(value: string, fallback = "-"): string {
  const cleaned = value.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  return cleaned || fallback;
}

export function createMetaReminderWhatsApp(
  config: MetaConfig,
  templateConfig: { name: string; language: string },
  request: typeof fetch = fetch,
  timeoutMs = 15_000,
): WhatsAppSender {
  const client = {
    apiVersion: config.WHATSAPP_API_VERSION,
    phoneNumberId: config.phoneNumberId,
    accessToken: config.WHATSAPP_ACCESS_TOKEN,
  };
  return {
    async send(visit, destination) {
      if (!destination || !isReminderEvent(destination.event)) {
        return { status: "failed", errorCode: "UNSUPPORTED_NOTIFICATION_EVENT", retryable: false };
      }
      const recipient = config.fixedRecipient ?? destination.to;
      if (!recipient || !isE164Phone(recipient)) {
        return { status: "failed", errorCode: "INVALID_WHATSAPP_RECIPIENT", retryable: false };
      }
      const leadLabel = sanitizeTemplateParameter(reminderLeadLabel(destination.event));
      const visitTime = new Intl.DateTimeFormat("en-GB", {
        timeZone: visit.timezone,
        dateStyle: "medium",
        timeStyle: "short",
      }).format(visit.startsAt);
      const clinicLabel = destination.clinic
        ? `${destination.clinic.clinicName} (${destination.clinic.doctorName})`
        : "Your clinic";
      const buildPayload = (languageCode: string) => ({
        messaging_product: "whatsapp",
        to: recipient.slice(1),
        type: "template",
        template: {
          name: templateConfig.name,
          language: { code: languageCode },
          components: [{
            type: "body",
            parameters: [
              { type: "text", text: leadLabel },
              { type: "text", text: sanitizeTemplateParameter(visitTime) },
              { type: "text", text: sanitizeTemplateParameter(visit.timezone) },
              { type: "text", text: sanitizeTemplateParameter(clinicLabel, "Your clinic") },
            ],
          }],
        },
      });

      const primary = await sendMetaTemplateMessage(client, buildPayload(templateConfig.language), request, timeoutMs);
      // META_132001 means the translation was rejected pre-send (e.g. hello_world uses en_US while custom templates use en).
      if (primary.status === "failed" && primary.errorCode === "META_132001" && templateConfig.language.includes("_")) {
        const baseLanguage = templateConfig.language.split("_")[0];
        return sendMetaTemplateMessage(client, buildPayload(baseLanguage), request, timeoutMs);
      }
      return primary;
    },
  };
}
