import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CANCELLATION_COOLDOWN_MS, cancellationCooldownUntil } from "@/modules/booking/cancellation-policy";
import { cancelledMessage, confirmCancellationMessage, handoffMessage } from "@/modules/notifications/conversation-messages";
import { isStaleInteractiveId, parseDateInput, parseSlotInput } from "@/modules/notifications/conversation-parser";
import { createMetaCancellationSender, createMetaConversationSender, incomingReplies, readConversationMetaConfig, verifyMetaSignature } from "@/modules/notifications/meta-conversation";

const config = { WHATSAPP_ACCESS_TOKEN: "secret-token", WHATSAPP_API_VERSION: "v22.0", WHATSAPP_PHONE_NUMBER_ID: "123456789", WHATSAPP_APP_SECRET: "app-secret", WHATSAPP_VERIFY_TOKEN: "a-verify-token-long-enough" };

describe("Meta WhatsApp conversation adapter", () => {
  it("validates webhook signatures against the raw request body", () => {
    const raw = '{"entry":[]}';
    const signature = `sha256=${createHmac("sha256", config.WHATSAPP_APP_SECRET).update(raw).digest("hex")}`;
    expect(verifyMetaSignature(raw, signature, config.WHATSAPP_APP_SECRET)).toBe(true);
    expect(verifyMetaSignature(raw, signature, "wrong-secret")).toBe(false);
    expect(verifyMetaSignature(raw, null, config.WHATSAPP_APP_SECRET)).toBe(false);
  });
  it("requires opt-in and validates server-only settings without echoing values", () => {
    expect(readConversationMetaConfig({ WHATSAPP_CONVERSATION_ENABLED: "false" })).toBeNull();
    expect(readConversationMetaConfig({ WHATSAPP_CONVERSATION_ENABLED: "true", ...config })).toEqual({ ...config, WHATSAPP_CANCELLATION_TEMPLATE_NAME: "appointment_cancelled", WHATSAPP_TEMPLATE_LANGUAGE: "en_US" });
    expect(readConversationMetaConfig({ WHATSAPP_CONVERSATION_ENABLED: "true", ...config, WHATSAPP_TEMPLATE_LANGUAGE: "en" })).toEqual({ ...config, WHATSAPP_CANCELLATION_TEMPLATE_NAME: "appointment_cancelled", WHATSAPP_TEMPLATE_LANGUAGE: "en" });
    expect(() => readConversationMetaConfig({ WHATSAPP_CONVERSATION_ENABLED: "true", ...config, WHATSAPP_ACCESS_TOKEN: "bad secret" })).toThrow("Invalid WhatsApp conversation configuration");
  });
  it("extracts unique incoming text and button/list replies while ignoring delivery statuses", () => {
    expect(incomingReplies({ entry: [{ changes: [{ value: { messages: [
      { id: "wamid.1", from: "919876543210", timestamp: "1", type: "text", text: { body: "Hi" } },
      { id: "wamid.2", from: "919876543210", interactive: { type: "button_reply", button_reply: { id: "book" } } },
      { id: "wamid.3", from: "919876543210", interactive: { type: "list_reply", list_reply: { id: "D:2026-11-20" } } },
      { id: "wamid.5", from: "919876543210", type: "image", image: { id: "img.1" } },
      { id: "wamid.6", from: "919876543210", type: "audio", audio: { id: "aud.1" } },
    ] } }] }] })).toEqual([
      { id: "wamid.1", phone: "+919876543210", text: "Hi" },
      { id: "wamid.2", phone: "+919876543210", text: "book" },
      { id: "wamid.3", phone: "+919876543210", text: "D:2026-11-20" },
      { id: "wamid.5", phone: "+919876543210", text: "", unsupported: true },
      { id: "wamid.6", phone: "+919876543210", text: "", unsupported: true },
    ]);
    expect(incomingReplies({ entry: [{ changes: [{ value: { statuses: [{ id: "wamid.4" }] } }] }] })).toEqual([]);
  });
  it("sends recipient-directed buttons and list payloads without exposing credentials", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
    const sender = createMetaConversationSender(readConversationMetaConfig({ WHATSAPP_CONVERSATION_ENABLED: "true", ...config })!, request);
    await sender.send("+919876543210", { type: "buttons", body: "Welcome", buttons: [{ id: "book", title: "Book" }, { id: "support", title: "Support" }] });
    await sender.send("+919876543210", { type: "list", body: "Select a date", button: "Dates", section: "Available", rows: [{ id: "D:2026-11-20", title: "Fri, 20 Nov" }] });
    const requests = request.mock.calls.map(([url, options]) => ({ url, body: JSON.parse(String(options?.body)) }));
    expect(requests[0].body).toMatchObject({ to: "919876543210", type: "interactive", interactive: { type: "button" } });
    expect(requests[1].body).toMatchObject({ to: "919876543210", type: "interactive", interactive: { type: "list" } });
    expect(JSON.stringify(requests)).not.toContain(config.WHATSAPP_ACCESS_TOKEN);
  });
  it("uses the approved cancellation template for the verified patient recipient", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ messages: [{ id: "wamid.synthetic" }] }));
    const sender = createMetaCancellationSender(readConversationMetaConfig({ WHATSAPP_CONVERSATION_ENABLED: "true", ...config })!, request);
    await expect(sender.send({ startsAt: new Date("2026-11-10T09:00:00Z"), timezone: "UTC" }, {
      to: "+919876543210", event: "appointment_cancelled", cancellationReason: "Doctor unavailable", sameDaySlots: ["09:20", "09:40"],
      bookingUrl: "https://clinic.example/book?date=2026-11-10",
    })).resolves.toEqual({ status: "accepted", apiMessageId: "wamid.synthetic" });
    const payload = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({ to: "919876543210", type: "template", template: { name: "appointment_cancelled", language: { code: "en_US" }, components: [{ type: "body", parameters: [
      { type: "text" }, { type: "text", text: "UTC" }, { type: "text", text: "Doctor unavailable" },
      { type: "text", text: "09:20, 09:40" },
      { type: "text", text: "https://clinic.example/book?date=2026-11-10" },
    ] }] } });
    expect(JSON.stringify(payload)).not.toContain(config.WHATSAPP_ACCESS_TOKEN);
  });
  it("tells the patient when the cancelled day has no available slots", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ messages: [{ id: "wamid.synthetic" }] }));
    const sender = createMetaCancellationSender(readConversationMetaConfig({ WHATSAPP_CONVERSATION_ENABLED: "true", ...config })!, request);
    await sender.send({ startsAt: new Date("2026-11-10T09:00:00Z"), timezone: "UTC" }, {
      to: "+919876543210", event: "appointment_cancelled", cancellationReason: "Doctor unavailable", sameDaySlots: [], bookingUrl: "https://clinic.example/book?date=2026-11-10",
    });
    const payload = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(payload.template.components[0].parameters).toContainEqual({ type: "text", text: "Doctor unavailable" });
    expect(payload.template.components[0].parameters).toContainEqual({ type: "text", text: "No same-day slots are available." });
    expect(payload.template.components[0].parameters).toContainEqual({ type: "text", text: "https://clinic.example/book?date=2026-11-10" });
  });
  it("classifies Meta rate limits and temporary failures without exposing response bodies", async () => {
    for (const [status, code] of [[429, "META_RATE_LIMIT"], [503, "META_TEMPORARY_FAILURE"]] as const) {
      const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("private provider details", { status }));
      const sender = createMetaConversationSender(readConversationMetaConfig({ WHATSAPP_CONVERSATION_ENABLED: "true", ...config })!, request);
      await expect(sender.send("+919876543210", { type: "text", body: "Hello" })).rejects.toThrow(code);
      expect(String(request.mock.calls[0][1]?.body)).not.toContain(config.WHATSAPP_ACCESS_TOKEN);
    }
  });
  it("keeps only safe diagnostic fields from Meta's rejection", async () => {
    const providerDetails = "private provider details";
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: 190, error_subcode: 463, message: providerDetails },
    }, { status: 401 }));
    const sender = createMetaConversationSender(readConversationMetaConfig({ WHATSAPP_CONVERSATION_ENABLED: "true", ...config })!, request);
    const result = await sender.send("+919876543210", { type: "text", body: "Hello" }).catch((error: unknown) => error);
    expect(result).toMatchObject({ message: "META_REJECTED_MESSAGE", httpStatus: 401, providerCode: 190, providerSubcode: 463 });
    expect(JSON.stringify(result)).not.toContain(providerDetails);
  });
});

describe("WhatsApp conversation date & slot guardrails", () => {
  const window = { today: "2026-11-10", lastDate: "2026-11-24" }; // 2026-11-10 is a Tuesday

  it("resolves unambiguous clinic-local dates and flags past or out-of-window dates", () => {
    expect(parseDateInput("today", window)).toEqual({ kind: "exact", date: "2026-11-10" });
    expect(parseDateInput("Tomorrow", window)).toEqual({ kind: "exact", date: "2026-11-11" });
    expect(parseDateInput("2026-11-12", window)).toEqual({ kind: "exact", date: "2026-11-12" });
    expect(parseDateInput("12 Nov", window)).toEqual({ kind: "exact", date: "2026-11-12" });
    expect(parseDateInput("Nov 13 2026", window)).toEqual({ kind: "exact", date: "2026-11-13" });

    expect(parseDateInput("yesterday", window)).toEqual({ kind: "out_of_range", date: "2026-11-09", reason: "past" });
    expect(parseDateInput("2026-11-01", window)).toEqual({ kind: "out_of_range", date: "2026-11-01", reason: "past" });
    expect(parseDateInput("2026-12-15", window)).toEqual({ kind: "out_of_range", date: "2026-12-15", reason: "too_far" });
    expect(parseDateInput("2026-02-30", window)).toEqual({ kind: "invalid" });
    expect(parseDateInput("31 Feb", window)).toEqual({ kind: "invalid" });
  });

  it("treats weekdays and vague date phrases as ambiguous instead of guessing", () => {
    expect(parseDateInput("next Friday", window)).toEqual({
      kind: "ambiguous",
      reason: "weekday",
      candidates: ["2026-11-13", "2026-11-20"],
    });
    expect(parseDateInput("Friday", window)).toEqual({
      kind: "ambiguous",
      reason: "weekday",
      candidates: ["2026-11-13", "2026-11-20"],
    });
    expect(parseDateInput("this evening", window)).toEqual({ kind: "ambiguous", reason: "vague" });
    expect(parseDateInput("next week", window)).toEqual({ kind: "ambiguous", reason: "vague" });
  });

  it("filters partial slot selections in clinic-local time and rejects out-of-range inputs", () => {
    // UTC times in Asia/Kolkata (+05:30): 03:30Z -> 09:00, 04:00Z -> 09:30, 09:30Z -> 15:00, 10:00Z -> 15:30
    const slots = [
      { startsAt: "2026-11-11T03:30:00Z", label: "9:00 AM – 9:20 AM" },
      { startsAt: "2026-11-11T04:00:00Z", label: "9:30 AM – 9:50 AM" },
      { startsAt: "2026-11-11T09:30:00Z", label: "3:00 PM – 3:20 PM" },
      { startsAt: "2026-11-11T10:00:00Z", label: "3:30 PM – 3:50 PM" },
    ];
    expect(parseSlotInput("morning", slots, "Asia/Kolkata")).toEqual({
      kind: "matches",
      slots: slots.slice(0, 2),
      filterLabel: "morning",
    });
    expect(parseSlotInput("around 3", slots, "Asia/Kolkata")).toEqual({
      kind: "matches",
      slots: slots.slice(2, 4),
      filterLabel: "around 3",
    });
    expect(parseSlotInput("9:30 am", slots, "Asia/Kolkata")).toEqual({
      kind: "matches",
      slots: [slots[1]],
      filterLabel: "9:30 am",
    });
    expect(parseSlotInput("evening", slots, "Asia/Kolkata")).toEqual({ kind: "no_match", filterLabel: "evening" });
    expect(parseSlotInput("99", slots, "Asia/Kolkata")).toEqual({ kind: "no_match", filterLabel: "99" });
    expect(parseSlotInput("25:00", slots, "Asia/Kolkata")).toEqual({ kind: "no_match", filterLabel: "25:00" });
    expect(parseSlotInput("whenever works", slots, "Asia/Kolkata")).toEqual({ kind: "invalid" });
  });

  it("identifies stale interactive payload IDs and formats policy/handoff messages", () => {
    expect(isStaleInteractiveId("D:2026-11-12")).toBe(true);
    expect(isStaleInteractiveId("S:2026-11-12T09:00:00Z")).toBe(true);
    expect(isStaleInteractiveId("confirm_updates")).toBe(true);
    expect(isStaleInteractiveId("C:CONFIRM:abc")).toBe(true);
    expect(isStaleInteractiveId("hello")).toBe(false);

    const latePrompt = confirmCancellationMessage("2026-11-10T09:00:00Z", "UTC", "cid-1", true);
    expect(latePrompt.body).toContain("within 2 hours");
    expect(latePrompt.body).toContain("late cancellation");

    const cooldownReply = cancelledMessage({ late: true, cooldown: true, contact: "Clinic support: +15550001111" });
    expect(cooldownReply.body).toContain("late cancellation");
    expect(cooldownReply.body).toContain("wait 3 hours");
    expect(cooldownReply.body).toContain("+15550001111");

    const handoff = handoffMessage({ phone: "+15550001111", email: "desk@clinic.example" }, true);
    expect(handoff.type).toBe("buttons");
    expect(handoff.body).toContain("front desk");
    expect(handoff.body).toContain("+15550001111");
    expect(handoff.type === "buttons" && handoff.buttons.map((b) => b.id)).toContain("cancel_appointment");

    const first = new Date("2026-11-10T08:00:00Z");
    const second = new Date("2026-11-10T09:00:00Z");
    expect(cancellationCooldownUntil([first])).toBe(0);
    expect(cancellationCooldownUntil([first, second])).toBe(second.getTime() + CANCELLATION_COOLDOWN_MS);
  });
});
