import { describe, expect, it } from "vitest";
import { clinicContactSchema, contactSchema } from "@/modules/booking/models";
import {
  buildWhatsAppBookingUrl,
  buildWhatsAppLoginUrl,
  internalWhatsAppEmail,
  isInternalWhatsAppEmail,
  parseWhatsAppLoginCode,
  readWhatsAppBookingUrl,
  readWhatsAppPublicNumber,
  verifiedPatientEmailAddress,
  whatsappWebLoginAvailable,
} from "@/modules/identity/whatsapp-login";

describe("WhatsApp phone-first login helpers (#84)", () => {
  it("parses case-insensitive LOGIN codes and ignores unrelated messages", () => {
    expect(parseWhatsAppLoginCode("LOGIN K7M9P2XQ")).toBe("K7M9P2XQ");
    expect(parseWhatsAppLoginCode("  login   ab12cd34  ")).toBe("AB12CD34");
    expect(parseWhatsAppLoginCode("LOGIN 12345")).toBeNull();
    expect(parseWhatsAppLoginCode("LOGIN toolong1234567")).toBeNull();
    expect(parseWhatsAppLoginCode("book appointment")).toBeNull();
    expect(parseWhatsAppLoginCode("Hi there")).toBeNull();
  });

  it("gates web Sign in with WhatsApp on WHATSAPP_CONVERSATION_ENABLED and normalizes E.164 WHATSAPP_PUBLIC_NUMBER", () => {
    expect(readWhatsAppPublicNumber({ WHATSAPP_CONVERSATION_ENABLED: "false", WHATSAPP_PUBLIC_NUMBER: "+919876543210" })).toBeNull();
    expect(readWhatsAppPublicNumber({ WHATSAPP_CONVERSATION_ENABLED: "true", WHATSAPP_PUBLIC_NUMBER: "919876543210" })).toBeNull();
    expect(readWhatsAppPublicNumber({ WHATSAPP_CONVERSATION_ENABLED: "true", WHATSAPP_PUBLIC_NUMBER: "+1 555-123-4567", PATIENT_DEMO_MODE: "true" })).toBe("+15551234567");
    expect(readWhatsAppPublicNumber({ WHATSAPP_CONVERSATION_ENABLED: "true", WHATSAPP_PUBLIC_NUMBER: "+919876543210" })).toBe("+919876543210");
    expect(whatsappWebLoginAvailable({ WHATSAPP_CONVERSATION_ENABLED: "true", WHATSAPP_PUBLIC_NUMBER: "+919876543210" })).toBe(true);
    expect(whatsappWebLoginAvailable({ WHATSAPP_CONVERSATION_ENABLED: "true" })).toBe(false);
  });

  it("builds clean wa.me login and direct booking URLs without leading plus sign", () => {
    expect(buildWhatsAppLoginUrl("+919876543210", "K7M9P2XQ")).toBe("https://wa.me/919876543210?text=LOGIN%20K7M9P2XQ");
    expect(buildWhatsAppBookingUrl("+919876543210")).toBe("https://wa.me/919876543210?text=book");
    expect(readWhatsAppBookingUrl({ WHATSAPP_CONVERSATION_ENABLED: "true", WHATSAPP_PUBLIC_NUMBER: "+919876543210" })).toBe("https://wa.me/919876543210?text=book");
    expect(readWhatsAppBookingUrl({ WHATSAPP_CONVERSATION_ENABLED: "false", WHATSAPP_PUBLIC_NUMBER: "+919876543210" })).toBeNull();
  });

  it("identifies internal @whatsapp.local placeholders and never treats them as verified real emails", () => {
    const internal = internalWhatsAppEmail("a".repeat(64));
    expect(isInternalWhatsAppEmail(internal)).toBe(true);
    expect(isInternalWhatsAppEmail("WA-TEST@WHATSAPP.LOCAL")).toBe(true);
    expect(isInternalWhatsAppEmail("patient@example.test")).toBe(false);
    expect(verifiedPatientEmailAddress({ email: internal, emailVerified: false })).toBeNull();
    expect(verifiedPatientEmailAddress({ email: internal, emailVerified: true })).toBeNull();
    expect(verifiedPatientEmailAddress({ email: "patient@example.test", emailVerified: false })).toBeNull();
    expect(verifiedPatientEmailAddress({ email: "patient@example.test", emailVerified: true })).toBe("patient@example.test");
  });

  it("allows optional email in patient contacts while keeping email required for clinic receptionist contacts", () => {
    expect(contactSchema.parse({ name: "Asha Rao", phone: "+919876543210" })).toEqual({
      name: "Asha Rao",
      phone: "+919876543210",
    });
    expect(contactSchema.parse({ name: "Asha Rao", phone: "+919876543210", email: "asha@example.test" })).toEqual({
      name: "Asha Rao",
      phone: "+919876543210",
      email: "asha@example.test",
    });
    expect(clinicContactSchema.safeParse({ name: "Asha Rao", phone: "+919876543210" }).success).toBe(false);
    expect(clinicContactSchema.safeParse({ name: "Asha Rao", phone: "+919876543210", email: "asha@example.test" }).success).toBe(true);
  });
});
