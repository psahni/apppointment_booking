import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { patientSession, patientUser } from "@/db/schema/auth";
import { appointments, bookingAudit } from "@/db/schema/booking";
import { notifications, whatsappConsents, whatsappPatientLinks, whatsappReplyEvents } from "@/db/schema/notifications";
import { createPatientBookingAccess } from "@/modules/booking/access";
import { createDoctorAppointmentsService } from "@/modules/booking/doctor-appointments";
import { createPatientCancellationService } from "@/modules/booking/patient-cancellation";
import { createBookingService } from "@/modules/booking/service";
import { createWhatsAppConversationService } from "@/modules/notifications/conversation-service";
import { createWhatsAppDelivery } from "@/modules/notifications/delivery";
import { whatsappBookingEvents, whatsappCancellationEvents } from "@/modules/notifications/events";
import { MetaConversationSendError } from "@/modules/notifications/meta-conversation";
import { readWhatsAppTokenHealth } from "@/modules/notifications/token-health";
import { createSlotAvailabilityService } from "@/modules/scheduling/slots";
import { adminEmail, baseURL, configuration, date, doctorInput, input, setupBookingIntegration } from "./booking-fixtures";

const ctx = setupBookingIntegration("whatsapp_conversation_test");

function whatsappConversation(phone: string, conversationClock = ctx.clock) {
  const waBooking = createBookingService(ctx.database.db, { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.protection, conversationClock, whatsappBookingEvents);
  const send = vi.fn(async () => {});
  const flow = createWhatsAppConversationService(ctx.database.db, waBooking, createSlotAvailabilityService(ctx.database.db, conversationClock), ctx.identity.patient, { send }, ctx.protectionKey, conversationClock);
  return { flow, send, message: (body: string, id: string = randomUUID()) => flow.process(phone, id, body) };
}
async function chooseWhatsAppSlot(message: (body: string, id?: string) => ReturnType<ReturnType<typeof createWhatsAppConversationService>["process"]>, email: string, name = "Synthetic WhatsApp Patient") {
  await message("Hi"); await message("book"); await message(name); await message(email);
  const dates = await message("0000");
  return chooseWhatsAppDate(message, dates);
}
async function chooseWhatsAppDate(
  message: ReturnType<typeof whatsappConversation>["message"],
  dates: Awaited<ReturnType<ReturnType<typeof whatsappConversation>["message"]>>,
  dateIndex = 0,
) {
  if (dates?.reply.type !== "list") throw new Error("Expected available dates.");
  const dateId = dates.reply.rows.filter((row) => /^D:\d/.test(row.id))[dateIndex]?.id;
  if (!dateId) throw new Error("No available date option.");
  const times = await message(dateId);
  if (times?.reply.type !== "list") throw new Error("Expected available time slots.");
  const slotId = times.reply.rows.find((row) => row.id.startsWith("S:"))?.id;
  if (!slotId) throw new Error("No available time option.");
  await message(slotId);
  return { dateId, slotId, startsAt: slotId.slice(2) };
}

describe("WhatsApp conversational booking", () => {
  it("validates the patient name, supports cancellation before commit, and returns clinic support details", async () => {
    const phone = "+919899999991", flow = whatsappConversation(phone);
    await flow.message("Hi"); await flow.message("book");
    const invalidName = await flow.message("\n\u0001");
    expect(invalidName?.state).toBe("WAITING_FOR_NAME");
    expect(invalidName?.reply.type).toBe("text");
    expect((await flow.message("cancel"))?.state).toBe("MAIN_MENU");
    const cfg = configuration(); cfg.phone = "+911234567890"; cfg.email = "help@example.test";
    await ctx.clinic.save(ctx.credentials.admin, cfg);
    const support = await flow.message("support");
    expect(support?.state).toBe("SUPPORT_REQUESTED");
    expect(support?.reply.type === "buttons" && support.reply.body).toContain("+911234567890");
    expect(support?.reply.type === "buttons" && support.reply.body).toContain("help@example.test");

    const second = whatsappConversation("+919899999992");
    const slot = await chooseWhatsAppSlot(second.message, `wa-${randomUUID()}@example.test`);
    expect((await second.message("Cancel."))?.state).toBe("MAIN_MENU");
    expect(await ctx.database.db.select({ id: appointments.id }).from(appointments)).toHaveLength(0);
    expect(slot.startsAt).toContain("T");
  });

  it("expires interrupted conversations and rejects an invalid email code without registering a patient", async () => {
    let instant = new Date(ctx.now);
    const flow = whatsappConversation("+919899999993", () => instant);
    await flow.message("Hi"); await flow.message("book"); await flow.message("Synthetic Patient");
    instant = new Date(instant.getTime() + 31 * 60_000);
    expect((await flow.message("not an email"))?.state).toBe("MAIN_MENU");

    const email = `bad-code-${randomUUID()}@example.test`, authFlow = whatsappConversation("+919899999994");
    await authFlow.message("Hi"); await authFlow.message("book"); await authFlow.message("Synthetic Patient"); await authFlow.message(email);
    expect(await authFlow.message("1111")).toMatchObject({ state: "WAITING_FOR_EMAIL", reply: { type: "text", body: expect.stringContaining("invalid or expired") } });
    expect((await authFlow.message("D:2026-11-10"))?.state).toBe("WAITING_FOR_EMAIL");
    expect(await ctx.database.db.select().from(patientUser).where(eq(patientUser.email, email))).toHaveLength(0);
  });

  it("serializes two valid OTP messages and sends only one date picker", async () => {
    const flow = whatsappConversation("+919899999981"), email = `duplicate-${randomUUID()}@example.test`;
    await flow.message("book"); await flow.message("Synthetic Patient"); await flow.message(email);
    flow.send.mockClear();
    const replies = await Promise.all([flow.message("0000"), flow.message("0000")]);
    expect(replies.filter(Boolean)).toMatchObject([{ state: "SELECTING_DATE", reply: { type: "list" } }]);
    expect(flow.send).toHaveBeenCalledTimes(1);
    const [patient] = await ctx.database.db.select().from(patientUser).where(eq(patientUser.email, email));
    expect(await ctx.database.db.select().from(patientSession).where(eq(patientSession.userId, patient.id))).toHaveLength(1);
    expect(await ctx.database.db.select().from(whatsappPatientLinks).where(eq(whatsappPatientLinks.patientUserId, patient.id))).toHaveLength(1);
  });

  it("verifies a website account on first use and books again from its linked number without a code", async () => {
    const phone = "+919899999982", verified = whatsappConversation(phone);
    await verified.message("book"); await verified.message("Synthetic Patient");
    expect((await verified.message(adminEmail))?.state).toBe("WAITING_FOR_CODE");
    await chooseWhatsAppDate(verified.message, await verified.message("0000"));
    expect((await verified.message("confirm_no_updates"))?.state).toBe("BOOKING_COMPLETED");
    const returning = whatsappConversation(phone);
    expect((await returning.message("book_appointment"))?.state).toBe("WAITING_FOR_NAME");
    await returning.message("Synthetic Patient");
    const dates = await returning.message(adminEmail);
    expect(dates?.state).toBe("SELECTING_DATE");
    await chooseWhatsAppDate(returning.message, dates, 1);
    expect((await returning.message("confirm_no_updates"))?.state).toBe("BOOKING_COMPLETED");
    expect(await ctx.database.db.select().from(appointments)).toHaveLength(2);
  });

  it("requires a code and explicit replacement on a new number and rejects a stale linked checkout", async () => {
    const first = whatsappConversation("+919899999983"), second = whatsappConversation("+919899999984");
    const email = `replacement-${randomUUID()}@example.test`;
    await first.message("book"); await first.message("Synthetic Patient"); await first.message(email);
    expect((await first.message("0000"))?.state).toBe("SELECTING_DATE");
    await first.message("cancel"); await first.message("book"); await first.message("Synthetic Patient");
    await chooseWhatsAppDate(first.message, await first.message(email));
    const [original] = await ctx.database.db.select().from(whatsappPatientLinks);

    await second.message("book"); await second.message("Synthetic Patient");
    expect((await second.message(email))?.state).toBe("WAITING_FOR_CODE");
    expect((await second.message("0000"))?.state).toBe("CONFIRMING_NUMBER_REPLACEMENT");
    expect(await ctx.database.db.select().from(whatsappPatientLinks)).toEqual([original]);
    expect((await second.message("keep_number"))?.state).toBe("SELECTING_DATE");
    expect(await ctx.database.db.select().from(whatsappPatientLinks)).toEqual([original]);
    await second.message("cancel"); await second.message("book"); await second.message("Synthetic Patient");
    expect((await second.message(email))?.state).toBe("WAITING_FOR_CODE");
    await second.message("0000");
    expect((await second.message("replace_number"))?.state).toBe("SELECTING_DATE");

    expect((await first.message("confirm_no_updates"))?.state).toBe("WAITING_FOR_EMAIL");
    expect(await ctx.database.db.select().from(appointments)).toHaveLength(0);
    expect((await first.message(email))?.state).toBe("WAITING_FOR_CODE");
    await second.message("cancel"); await second.message("book"); await second.message("Synthetic Patient");
    expect((await second.message(email))?.state).toBe("SELECTING_DATE");
  });

  it("offers no dates when the schedule is closed and rechecks a slot taken mid-conversation", async () => {
    const closed = configuration(); closed.weeklyHours.forEach((day) => { day.intervals = []; }); await ctx.clinic.save(ctx.credentials.admin, closed);
    const noSlots = whatsappConversation("+919899999995");
    await noSlots.message("Hi"); await noSlots.message("book"); await noSlots.message("Synthetic Patient"); await noSlots.message(`wa-${randomUUID()}@example.test`);
    const empty = await noSlots.message("0000");
    expect(empty?.state).toBe("SELECTING_DATE"); expect(empty?.reply.type).toBe("text");
    expect(empty?.reply.type === "text" && empty.reply.body).toContain("no available appointment times");

    await ctx.clinic.save(ctx.credentials.admin, configuration());
    const flow = whatsappConversation("+919899999996"), email = `taken-${randomUUID()}@example.test`;
    const choice = await chooseWhatsAppSlot(flow.message, email);
    await ctx.service.bookPatient(ctx.credentials.other, input(choice.startsAt));
    const result = await flow.message("confirm_updates");
    expect(result?.state).toBe("SELECTING_DATE");
    expect(result?.reply.type === "text" && result.reply.body).toContain("no longer available");
    expect(await ctx.database.db.select().from(appointments)).toHaveLength(1);
  });

  it("verifies email, books through the shared transaction and safely replays a webhook", async () => {
    const email = `wa-${randomUUID()}@example.test`, phone = "+919876543210";
    const cfg = configuration();
    cfg.phone = "+911234567890";
    await ctx.clinic.save(ctx.credentials.admin, cfg);
    const waBooking = createBookingService(ctx.database.db, { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.protection, ctx.clock, whatsappBookingEvents);
    const send = vi.fn(async () => {});
    const flow = createWhatsAppConversationService(ctx.database.db, waBooking, createSlotAvailabilityService(ctx.database.db, ctx.clock), ctx.identity.patient, { send }, ctx.protectionKey, ctx.clock);
    const inbound = (text: string) => flow.process(phone, randomUUID(), text);
    expect((await inbound("Hi"))?.reply.type).toBe("buttons");
    await inbound("book"); await inbound("Synthetic WhatsApp Patient"); await inbound(email);
    const codeReply = await inbound("0000");
    expect(codeReply?.state).toBe("SELECTING_DATE");
    expect(codeReply?.reply.type).toBe("list");
    const dateId = codeReply!.reply.type === "list" ? codeReply!.reply.rows[0].id : "";
    const timeReply = await inbound(dateId);
    expect(timeReply?.state).toBe("SELECTING_SLOT");
    const timeId = timeReply!.reply.type === "list" ? timeReply!.reply.rows[0].id : "";
    await inbound(timeId);
    const confirmationId = randomUUID();
    const confirmed = await flow.process(phone, confirmationId, "confirm_updates");
    expect(confirmed?.state).toBe("BOOKING_COMPLETED");
    expect(confirmed?.reply).toEqual({ type: "text", body: expect.stringMatching(/appointment is confirmed[\s\S]*Clinic support: \+911234567890/) });
    expect(await ctx.database.db.select({ id: appointments.id }).from(appointments).where(eq(appointments.source, "patient"))).toHaveLength(1);
    const [appointment] = await ctx.database.db.select().from(appointments).where(eq(appointments.source, "patient"));
    expect(ctx.protection.decrypt(appointment.id, appointment.contactCiphertext)).toMatchObject({ name: "Synthetic WhatsApp Patient", email, phone });
    expect(await ctx.database.db.select().from(whatsappConsents).where(eq(whatsappConsents.appointmentId, appointment.id))).toMatchObject([{ consented: true }]);
    expect(await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, appointment.id))).toHaveLength(0);
    const replyCount = send.mock.calls.length;
    expect(await flow.process(phone, confirmationId, "confirm_updates")).toBeNull();
    expect(send).toHaveBeenCalledTimes(replyCount + 1);
    expect(await ctx.database.db.select({ id: appointments.id }).from(appointments).where(eq(appointments.source, "patient"))).toHaveLength(1);
    expect(await inbound("cancel_booking")).toMatchObject({ state: "BOOKING_COMPLETED", reply: { type: "text" } });
    expect(await inbound("restart")).toMatchObject({ state: "BOOKING_COMPLETED", reply: { type: "buttons" } });
    expect(await inbound("menu")).toMatchObject({ state: "BOOKING_COMPLETED", reply: { type: "buttons" } });
    expect((await inbound("contact_support"))?.reply.body).toContain("+911234567890");
    const unrelatedAfterBooking = await inbound("Please do not cancel my appointment");
    expect(unrelatedAfterBooking).toMatchObject({ state: "BOOKING_COMPLETED", reply: { type: "buttons" } });
    expect(unrelatedAfterBooking?.reply.body).not.toContain("confirmed for");
    expect(unrelatedAfterBooking?.reply.body).not.toContain("Reference:");
    expect(await inbound("i want to cancel")).toMatchObject({
      state: "CONFIRMING_CANCELLATION", reply: { type: "buttons", body: expect.stringContaining("Cancel your appointment") },
    });
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, appointment.id)))[0].status).toBe("confirmed");
    await inbound("keep_appointment");
    for (const request of ["Could you please cancel my next appointment?", "I’d like to cancel my appointment"]) {
      expect((await inbound(request))?.state).toBe("CONFIRMING_CANCELLATION");
      await inbound("keep_appointment");
    }
    const doctor = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => ctx.protection, ctx.clock);
    await doctor.cancel(ctx.credentials.admin, doctorInput(appointment.id));
    expect(await inbound("Hi")).toMatchObject({ state: "MAIN_MENU", reply: { type: "buttons" } });
  });

  it("offers cancellation only after identifying a patient with an upcoming appointment", async () => {
    const flow = whatsappConversation("+919899999971");
    const appointment = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const cancelButton = { id: "cancel_appointment", title: "Cancel appointment" };
    const menu = { type: "buttons", buttons: expect.arrayContaining([cancelButton]) };
    expect((await flow.message("Hi"))?.reply).not.toMatchObject(menu);
    expect(await flow.message("Cancel my last appointment")).toMatchObject({ state: "WAITING_FOR_EMAIL" });
    expect(await flow.message(adminEmail)).toMatchObject({ state: "WAITING_FOR_CODE" });
    expect((await flow.message("0000"))?.reply.body).toContain("Cancel your appointment");
    expect((await flow.message("Keep appointment"))?.reply).toMatchObject({
      ...menu, body: "Cancellation stopped. I didn’t cancel your appointment.",
    });
    expect((await flow.message("Hi"))?.reply).toMatchObject(menu);
    expect((await flow.message(cancelButton.id))?.state).toBe("CONFIRMING_CANCELLATION");
    expect((await flow.message("K**eep appointment**"))?.reply).toMatchObject({
      ...menu, body: "Cancellation stopped. I didn’t cancel your appointment.",
    });
    expect((await flow.message("Keep appointment"))?.reply.body).toContain("no cancellation in progress");
    const [saved] = await ctx.database.db.select().from(appointments).where(eq(appointments.id, appointment.id));
    expect(saved.status).toBe("confirmed");

    const empty = whatsappConversation("+919899999972");
    expect((await empty.message("I want to cancel my appointment."))?.state).toBe("WAITING_FOR_EMAIL");
    await empty.message(`empty-${randomUUID()}@example.test`);
    expect(await empty.message("0000")).toMatchObject({ state: "MAIN_MENU", reply: {
      type: "buttons", body: "You don’t have any upcoming appointments to cancel.",
    } });
    expect((await empty.message("Hi"))?.reply).not.toMatchObject(menu);
  });

  it("reuses a linked identity, limits the choices to owned future appointments, and safely retries a failed reply", async () => {
    const phone = "+919899999973";
    let instant = new Date(ctx.now);
    const flow = whatsappConversation(phone, () => instant);
    const first = await ctx.service.bookPatient(ctx.credentials.patient, input());
    const second = await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-11T09:00:00Z"));
    const other = await ctx.service.bookPatient(ctx.credentials.other, input("2026-11-11T09:20:00Z"));
    await flow.message("Cancel my last appointment");
    await flow.message(adminEmail);
    expect((await flow.message("0000"))?.state).toBe("SELECTING_CANCELLATION");
    instant = new Date(instant.getTime() + 31 * 60_000);
    await flow.message("Cancel my last appointment");
    const choices = await flow.message(adminEmail);
    const expectedIds = [first, second].map(({ id }) => `C:SELECT:${id}`);
    expect(choices?.state).toBe("SELECTING_CANCELLATION");
    expect(choices?.reply.type === "list" && choices.reply.rows.map(({ id }) => id)).toEqual(expectedIds);
    expect((await flow.message(`C:SELECT:${other.id}`))?.reply.type).toBe("list");

    function confirmId(reply: Awaited<ReturnType<typeof flow.message>>) {
      return reply?.reply.type === "buttons" ? reply.reply.buttons.find(({ id }) => id.startsWith("C:CONFIRM:"))!.id : "";
    }
    const stale = confirmId(await flow.message(expectedIds[0]));
    await flow.message("keep_appointment");
    await flow.message("Cancel my last appointment");
    const active = confirmId(await flow.message(expectedIds[1]));
    expect(active).not.toBe(stale);
    expect((await flow.message(stale))?.state).toBe("CONFIRMING_CANCELLATION");
    const inboundId = randomUUID();
    flow.send.mockRejectedValueOnce(new Error("META_TEMPORARY_FAILURE"));
    await expect(flow.message(active, inboundId)).rejects.toThrow("WHATSAPP_REPLY_FAILED");
    expect(await flow.message(active, inboundId)).toBeNull();
    expect(flow.send).toHaveBeenLastCalledWith(phone, expect.objectContaining({ body: "Your appointment has been cancelled." }));
    const visits = await ctx.database.db.select({ id: appointments.id, status: appointments.status,
      reservationId: appointments.reservationId }).from(appointments);
    expect(visits).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, status: "confirmed" }),
      expect.objectContaining({ id: second.id, status: "cancelled", reservationId: null }),
      expect.objectContaining({ id: other.id, status: "confirmed" }),
    ]));
    const audits = await ctx.database.db.select().from(bookingAudit).where(and(eq(bookingAudit.appointmentId, second.id), eq(bookingAudit.action, "cancelled")));
    expect(audits).toMatchObject([{ actorKind: "patient", actorId: ctx.patientId }]);
    expect(await ctx.database.db.select().from(notifications).where(eq(notifications.appointmentId, second.id))).toHaveLength(0);
  });

  it("rechecks stale identity and eligibility before cancelling in WhatsApp", async () => {
    const flow = whatsappConversation("+919899999974");
    const appointment = await ctx.service.bookPatient(ctx.credentials.patient, input());
    ctx.now = new Date(new Date(appointment.startsAt).getTime() - 60_000);
    await flow.message("cancel my appointment");
    await flow.message(adminEmail);
    const selected = await flow.message("0000");
    const confirm = selected?.reply.type === "buttons" ? selected.reply.buttons[1].id : "";
    await ctx.database.db.delete(whatsappPatientLinks).where(eq(whatsappPatientLinks.patientUserId, ctx.patientId));
    expect((await flow.message(confirm))?.state).toBe("WAITING_FOR_EMAIL");
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, appointment.id)))[0].status).toBe("confirmed");

    await flow.message(adminEmail);
    const second = await flow.message("0000");
    const confirmAgain = second?.reply.type === "buttons" ? second.reply.buttons[1].id : "";
    ctx.now = new Date(appointment.startsAt);
    expect((await flow.message(confirmAgain))?.reply.body).toContain("can no longer be cancelled");
    expect((await ctx.database.db.select().from(appointments).where(eq(appointments.id, appointment.id)))[0].status).toBe("confirmed");
  });

  it("serializes simultaneous cancellations from WhatsApp and the website", async () => {
    const flow = whatsappConversation("+919899999975");
    const appointment = await ctx.service.bookPatient(ctx.credentials.patient, input());
    await flow.message("cancel my appointment");
    await flow.message(adminEmail);
    const selected = await flow.message("0000");
    const confirm = selected?.reply.type === "buttons" ? selected.reply.buttons[1].id : "";
    const [chat, web] = await Promise.all([
      flow.message(confirm),
      ctx.cancellationService().cancel(ctx.credentials.patient, { appointmentId: appointment.id }),
    ]);
    expect(chat?.reply.body).toBe("Your appointment has been cancelled.");
    expect(web).toEqual({ id: appointment.id, status: "cancelled" });
    expect(await ctx.counts()).toEqual([1, 0, 2, 1]);
  });

  it("queues one post-commit cancellation notice only for an opted-in verified WhatsApp number", async () => {
    const waBooking = createBookingService(ctx.database.db, { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.protection, ctx.clock, whatsappBookingEvents);
    const principal = await ctx.identity.patientAccess.requirePatientAccess(ctx.credentials.patient);
    const receipt = await waBooking.bookForWhatsApp(principal, { requestId: randomUUID(), startsAt: `${date}T09:00:00Z`, name: "Synthetic WhatsApp Patient", phone: "+919876543210", whatsappConsent: true });
    const cancel = createPatientCancellationService(ctx.database.db, ctx.identity.patientAccess, ctx.clock, whatsappCancellationEvents);
    await cancel.cancel(ctx.credentials.patient, { appointmentId: receipt.id });
    await cancel.cancel(ctx.credentials.patient, { appointmentId: receipt.id });
    const [job] = await ctx.database.db.select().from(notifications).where(and(eq(notifications.appointmentId, receipt.id), eq(notifications.event, "appointment_cancelled")));
    expect(job?.status).toBe("pending");
    const sender = { send: vi.fn(async (_visit: { startsAt: Date; timezone: string }, destination?: { to: string; event: "booking_created" | "appointment_cancelled"; cancellationReason?: string; sameDaySlots?: string[]; bookingUrl?: string }) => {
      expect(destination).toMatchObject({ to: "+919876543210", event: "appointment_cancelled", cancellationReason: "Cancelled at your request.", bookingUrl: "http://localhost:3000/book?date=2026-11-10" });
      expect(destination?.sameDaySlots).toContain("9:00 AM – 9:20 AM"); return { status: "accepted" as const, apiMessageId: "wamid.synthetic" };
    }) };
    const delivery = createWhatsAppDelivery(ctx.database.db, sender, ctx.clock, vi.fn(), async () => "+919876543210", baseURL);
    expect(await delivery.sendForAppointmentEvent(receipt.id, "appointment_cancelled")).toBe(true);
    expect(sender.send).toHaveBeenCalledTimes(1);
    const [sent] = await ctx.database.db.select().from(notifications).where(eq(notifications.id, job.id));
    expect(sent).toMatchObject({ status: "accepted", providerReference: "wamid.synthetic", attempts: 1 });

    const other = await ctx.identity.patientAccess.requirePatientAccess(ctx.credentials.other);
    const second = await waBooking.bookForWhatsApp(other, { requestId: randomUUID(), startsAt: `${date}T09:20:00Z`, name: "Other WhatsApp Patient", phone: "+919876543211", whatsappConsent: true });
    const doctor = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => ctx.protection, ctx.clock, whatsappCancellationEvents);
    await doctor.cancel(ctx.credentials.admin, doctorInput(second.id));
    const [clinicCancellation] = await ctx.database.db.select().from(notifications).where(and(eq(notifications.appointmentId, second.id), eq(notifications.event, "appointment_cancelled")));
    expect(clinicCancellation?.status).toBe("pending");
    const dynamicSender = { send: vi.fn(async (_visit: { startsAt: Date; timezone: string }, destination?: { to: string; event: "booking_created" | "appointment_cancelled"; cancellationReason?: string; sameDaySlots?: string[]; bookingUrl?: string }) => {
      expect(destination).toMatchObject({ to: "+919876543211", event: "appointment_cancelled", cancellationReason: "Doctor unavailable", bookingUrl: "http://localhost:3000/book?date=2026-11-10" });
      expect(destination?.sameDaySlots).toContain("9:20 AM – 9:40 AM"); return { status: "accepted" as const };
    }) };
    const dynamicDelivery = createWhatsAppDelivery(ctx.database.db, dynamicSender, ctx.clock, vi.fn(), async () => "+919876543211", baseURL);
    expect(await dynamicDelivery.runOnce("booking_created")).toBe(false);
    expect(await dynamicDelivery.runOnce("appointment_cancelled")).toBe(true);
    expect(dynamicSender.send).toHaveBeenCalledTimes(1);
  });

  it("stores an empty same-day slot list when a staff cancellation blocks the only slot", async () => {
    await ctx.schedule.saveOverride(ctx.credentials.admin, { date, mode: "custom", intervals: [{ start: "09:00", end: "09:20" }] });
    const waBooking = createBookingService(ctx.database.db, { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) }, ctx.protection, ctx.clock, whatsappBookingEvents);
    const principal = await ctx.identity.patientAccess.requirePatientAccess(ctx.credentials.patient);
    const receipt = await waBooking.bookForWhatsApp(principal, { requestId: randomUUID(), startsAt: `${date}T09:00:00Z`, name: "Synthetic WhatsApp Patient", phone: "+919876543210", whatsappConsent: true });
    const doctor = createDoctorAppointmentsService(ctx.database.db, ctx.identity.access, () => ctx.protection, ctx.clock, whatsappCancellationEvents);
    await doctor.cancel(ctx.credentials.admin, { ...doctorInput(receipt.id, true), rebookingInstruction: "Please choose another date." });
    const [job] = await ctx.database.db.select().from(notifications).where(and(eq(notifications.appointmentId, receipt.id), eq(notifications.event, "appointment_cancelled")));
    expect(job?.sameDaySlots).toEqual([]);

    const sender = { send: vi.fn(async (_visit: { startsAt: Date; timezone: string }, destination?: { to: string; event: "booking_created" | "appointment_cancelled"; cancellationReason?: string; sameDaySlots?: string[]; bookingUrl?: string }) => {
      expect(destination).toMatchObject({ cancellationReason: "Doctor unavailable", sameDaySlots: [], bookingUrl: "http://localhost:3000/book?date=2026-11-10" });
      return { status: "accepted" as const };
    }) };
    await createWhatsAppDelivery(ctx.database.db, sender, ctx.clock, vi.fn(), async () => "+919876543210", baseURL).runOnce("appointment_cancelled");
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it("handles unrecognized text before, during and after booking while preserving progress and explicit exits", async () => {
    const phone = "+919876543250", email = "unrecognized-flow@example.test";
    const chat = whatsappConversation(phone);

    // Before booking: unrecognized text offers booking menu and support.
    const before = await chat.message("random question");
    expect(before).toMatchObject({
      state: "MAIN_MENU",
      reply: {
        type: "buttons",
        body: expect.stringContaining("didn’t recognize"),
        buttons: expect.arrayContaining([{ id: "book", title: "Book appointment" }, { id: "support", title: "Contact support" }]),
      },
    });

    // Free-text name and email still work normally.
    await chat.message("book");
    expect((await chat.message("Asha Patel"))?.state).toBe("WAITING_FOR_EMAIL");
    await chat.message(email);
    const dates = await chat.message("0000");
    expect(dates?.state).toBe("SELECTING_DATE");

    // Unrecognized text at SELECTING_DATE re-prompts and preserves state.
    const badDate = await chat.message("next Tuesday please");
    expect(badDate).toMatchObject({
      state: "SELECTING_DATE",
      reply: { type: "list", body: expect.stringContaining("choose an available date") },
    });
    const dateRow = badDate?.reply.type === "list" ? badDate.reply.rows.find((row) => /^D:\d/.test(row.id)) : undefined;
    expect(dateRow).toBeDefined();
    const times = await chat.message(dateRow!.id);
    expect(times?.state).toBe("SELECTING_SLOT");

    // Unrecognized text at SELECTING_SLOT re-prompts and preserves the selected date.
    const badSlot = await chat.message("morning slot");
    expect(badSlot).toMatchObject({
      state: "SELECTING_SLOT",
      reply: { type: "list", body: expect.stringContaining("choose an available time") },
    });
    expect(badSlot?.data.date).toBe(dateRow!.id.slice(2));
    const slotRow = badSlot?.reply.type === "list" ? badSlot.reply.rows.find((row) => row.id.startsWith("S:")) : undefined;
    expect(slotRow).toBeDefined();
    expect((await chat.message(slotRow!.id))?.state).toBe("CONFIRMING_BOOKING");

    // Unrecognized text at CONFIRMING_BOOKING re-prompts and preserves the pending confirmation.
    const badConfirm = await chat.message("sounds good");
    expect(badConfirm).toMatchObject({
      state: "CONFIRMING_BOOKING",
      reply: { type: "text", body: expect.stringContaining("Choose Confirm + updates") },
    });
    const confirmed = await chat.message("confirm_no_updates");
    expect(confirmed?.state).toBe("BOOKING_COMPLETED");

    // After booking: unrelated message offers menu/support and never repeats appointment details.
    const after = await chat.message("thanks see you soon");
    expect(after).toMatchObject({
      state: "BOOKING_COMPLETED",
      reply: {
        type: "buttons",
        body: expect.stringContaining("didn’t recognize"),
        buttons: expect.arrayContaining([{ id: "book", title: "Book appointment" }, { id: "support", title: "Contact support" }]),
      },
    });
    expect(after?.reply.body).not.toContain("confirmed for");
    expect(after?.reply.body).not.toContain("Reference:");

    // Explicit Cancel during a new booking returns cleanly to MAIN_MENU.
    await chat.message("book");
    expect((await chat.message("Cancel"))?.state).toBe("MAIN_MENU");
  });

  it("returns a short fallback for unsupported media, deduplicates retries, and preserves one booking after a failed confirmation reply", async () => {
    const phone = "+919876543251", email = "media-retry@example.test";
    const waBooking = createBookingService(
      ctx.database.db,
      { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) },
      ctx.protection,
      ctx.clock,
      whatsappBookingEvents,
    );
    let failNextSend = false;
    const send = vi.fn(async (_to: string, _message: unknown) => {
      void _to;
      void _message;
      if (failNextSend) {
        failNextSend = false;
        throw new Error("META_TEMPORARY_FAILURE");
      }
    });
    const flow = createWhatsAppConversationService(
      ctx.database.db,
      waBooking,
      createSlotAvailabilityService(ctx.database.db, ctx.clock),
      ctx.identity.patient,
      { send },
      ctx.protectionKey,
      ctx.clock,
    );

    await flow.process(phone, randomUUID(), "Hi");
    await flow.process(phone, randomUUID(), "book");
    await flow.process(phone, randomUUID(), "Media Patient");

    // Unsupported image/audio preserves WAITING_FOR_EMAIL and name; duplicate webhook retry does not advance state.
    const mediaId = randomUUID();
    const mediaReply = await flow.process(phone, mediaId, "", { unsupported: true });
    expect(mediaReply).toMatchObject({
      state: "WAITING_FOR_EMAIL",
      reply: { type: "text", body: expect.stringContaining("only read text messages and menu selections") },
    });
    expect(mediaReply?.data.name).toBe("Media Patient");
    const sendsBeforeRetry = send.mock.calls.length;
    expect(await flow.process(phone, mediaId, "", { unsupported: true })).toBeNull();
    expect(send).toHaveBeenCalledTimes(sendsBeforeRetry + 1);

    // Continue cleanly with email, OTP, date, slot.
    await flow.process(phone, randomUUID(), email);
    const dates = await flow.process(phone, randomUUID(), "0000");
    const dateRow = dates?.reply.type === "list" ? dates.reply.rows.find((row) => /^D:\d/.test(row.id)) : undefined;
    const times = await flow.process(phone, randomUUID(), dateRow!.id);
    const slotRow = times?.reply.type === "list" ? times.reply.rows.find((row) => row.id.startsWith("S:")) : undefined;
    await flow.process(phone, randomUUID(), slotRow!.id);

    // Simulate Meta failing on the confirmation reply; webhook retry preserves the single committed appointment.
    const confirmMessageId = randomUUID();
    failNextSend = true;
    await expect(flow.process(phone, confirmMessageId, "confirm_no_updates")).rejects.toThrow("WHATSAPP_REPLY_FAILED");
    expect(await ctx.database.db.select({ id: appointments.id }).from(appointments).where(eq(appointments.source, "patient"))).toHaveLength(1);

    // Retry with same webhook messageId resends cached confirmation without creating a duplicate booking.
    expect(await flow.process(phone, confirmMessageId, "confirm_no_updates")).toBeNull();
    expect(await ctx.database.db.select({ id: appointments.id }).from(appointments).where(eq(appointments.source, "patient"))).toHaveLength(1);
    expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ type: "text", body: expect.stringContaining("Your appointment is confirmed") });
  });

  it("enforces explicit confirmation, handles ambiguous dates and partial slots, and rejects stale buttons", async () => {
    const phone = "+919876543260", email = "guardrails-flow@example.test";
    const chat = whatsappConversation(phone);

    // Stale interactive IDs at MAIN_MENU never create or cancel appointments.
    expect((await chat.message("confirm_updates"))?.state).toBe("MAIN_MENU");
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);

    await chat.message("book");
    // Stale button at WAITING_FOR_NAME does not advance state.
    expect((await chat.message("D:2026-11-11"))?.state).toBe("WAITING_FOR_NAME");
    await chat.message("Guardrail Patient");
    await chat.message(email);
    expect((await chat.message("0000"))?.state).toBe("SELECTING_DATE");

    // Stale confirmation button at SELECTING_DATE cannot skip to booking.
    const staleAtDate = await chat.message("confirm_updates");
    expect(staleAtDate?.state).toBe("SELECTING_DATE");
    expect(staleAtDate?.reply.body).toContain("earlier step");
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);

    // Past date, vague date, and ambiguous weekday all clarify without guessing.
    const pastReply = await chat.message("yesterday");
    expect(pastReply?.state).toBe("SELECTING_DATE");
    expect(pastReply?.reply.body).toContain("in the past");

    const weekdayReply = await chat.message("next Friday");
    expect(weekdayReply?.state).toBe("SELECTING_DATE");
    expect(weekdayReply?.reply.type).toBe("list");
    expect(weekdayReply?.reply.body).toContain("Which date did you mean?");

    // Unambiguous clinic-local relative date ("tomorrow" -> 2026-11-10 when ctx.now is 2026-11-09) opens slot selection without booking.
    const tomorrowReply = await chat.message("tomorrow");
    expect(tomorrowReply?.state).toBe("SELECTING_SLOT");
    expect(tomorrowReply?.data.date).toBe(date);
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);

    // Partial slot choice ("morning") filters options and waits for explicit selection (never books).
    const morningReply = await chat.message("morning");
    expect(morningReply?.state).toBe("SELECTING_SLOT");
    expect(morningReply?.reply.type).toBe("list");
    expect(morningReply?.reply.body).toContain('Matching times for "morning"');
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);

    // Out-of-range time/index explains no match and keeps user in SELECTING_SLOT.
    const noMatchReply = await chat.message("evening");
    expect(noMatchReply?.state).toBe("SELECTING_SLOT");
    expect(noMatchReply?.reply.body).toContain('No times matched "evening"');

    // Selecting an exact slot moves to CONFIRMING_BOOKING; only explicit confirm commits the booking.
    const chosenSlot = morningReply?.reply.type === "list" ? morningReply.reply.rows.find((row) => row.id.startsWith("S:")) : undefined;
    expect(chosenSlot).toBeDefined();
    const summary = await chat.message(chosenSlot!.id);
    expect(summary?.state).toBe("CONFIRMING_BOOKING");
    expect(summary?.reply.body).toContain("Guardrail Patient");
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);

    const confirmed = await chat.message("confirm_no_updates");
    expect(confirmed?.state).toBe("BOOKING_COMPLETED");
    expect(await ctx.counts()).toEqual([1, 1, 1, 1]);
  });

  it("enforces cancellation policy edge cases: late 2h warning, 3h cooldown after 2 cancellations, daily limit, and no-appointment fallback", async () => {
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), phone: "+1-555-0100", email: "desk@clinic.example" });
    const phone = "+919876543261";
    const chat = whatsappConversation(phone);

    // No upcoming appointment to cancel: replies clearly without throwing.
    await chat.message("cancel my appointment");
    await chat.message(adminEmail);
    const none = await chat.message("0000");
    expect(none?.state).toBe("MAIN_MENU");
    expect(none?.reply.body).toContain("don’t have any upcoming appointments to cancel");

    // Create first appointment via patient service on 2026-11-10 at 09:00Z, then try booking a 2nd slot on the same date via WhatsApp -> PATIENT_DAILY_LIMIT.
    const first = await ctx.service.bookPatient(ctx.credentials.patient, input(`${date}T09:00:00Z`));
    await chat.message("book");
    await chat.message("Daily Limit Patient");
    await chat.message(adminEmail);
    const sameDayTimes = await chat.message(`D:${date}`);
    const nextSlot = sameDayTimes?.reply.type === "list" ? sameDayTimes.reply.rows.find((row) => row.id.startsWith("S:")) : undefined;
    expect(nextSlot).toBeDefined();
    await chat.message(nextSlot!.id);
    const dailyLimitReply = await chat.message("confirm_no_updates");
    expect(dailyLimitReply?.state).toBe("SELECTING_DATE");
    expect(dailyLimitReply?.reply.body).toContain("already have an appointment on this clinic date");
    expect(dailyLimitReply?.reply.body).not.toContain("That time is no longer available");

    // Move clock to < 2 hours before first appointment (07:30Z for 09:00Z) and cancel in WhatsApp -> warns about late cancellation and records it.
    ctx.now = new Date(`${date}T07:30:00Z`);
    await chat.message("cancel my appointment");
    const latePrompt = await chat.message(adminEmail);
    expect(latePrompt?.state).toBe("CONFIRMING_CANCELLATION");
    expect(latePrompt?.reply.body).toContain("within 2 hours");
    expect(latePrompt?.reply.body).toContain("late cancellation");
    const confirmFirst = latePrompt?.reply.type === "buttons" ? latePrompt.reply.buttons.find((b) => b.id.startsWith("C:CONFIRM:"))!.id : "";
    const firstCancelled = await chat.message(confirmFirst);
    expect(firstCancelled?.state).toBe("MAIN_MENU");
    expect(firstCancelled?.reply.body).toContain("late cancellation");
    const [firstRow] = await ctx.database.db.select({ late: appointments.patientCancellationLate }).from(appointments).where(eq(appointments.id, first.id));
    expect(firstRow?.late).toBe(true);

    // Book a second appointment on 2026-11-11 and cancel it -> triggers 3-hour cooldown notice and blocks rebooking with cooldown explanation.
    const second = await ctx.service.bookPatient(ctx.credentials.patient, input("2026-11-11T09:00:00Z"));
    const secondPrompt = await chat.message("cancel my appointment");
    expect(secondPrompt?.state).toBe("CONFIRMING_CANCELLATION");
    expect(secondPrompt?.reply.body).not.toContain("late cancellation");
    const confirmSecond = secondPrompt?.reply.type === "buttons" ? secondPrompt.reply.buttons.find((b) => b.id.startsWith("C:CONFIRM:"))!.id : "";
    const secondCancelled = await chat.message(confirmSecond);
    expect(secondCancelled?.state).toBe("MAIN_MENU");
    expect(secondCancelled?.reply.body).toContain("wait 3 hours");
    expect(secondCancelled?.reply.body).toContain("+1-555-0100");
    expect((await ctx.database.db.select({ status: appointments.status }).from(appointments).where(eq(appointments.id, second.id)))[0]?.status).toBe("cancelled");

    // Attempting to book during the 3-hour cooldown explains the cooldown + clinic contact instead of claiming the slot is unavailable.
    await chat.message("book");
    await chat.message("Cooldown Patient");
    await chat.message(adminEmail);
    const laterTimes = await chat.message("D:2026-11-12");
    const laterSlot = laterTimes?.reply.type === "list" ? laterTimes.reply.rows.find((row) => row.id.startsWith("S:")) : undefined;
    expect(laterSlot).toBeDefined();
    await chat.message(laterSlot!.id);
    const cooldownBlocked = await chat.message("confirm_no_updates");
    expect(cooldownBlocked?.state).toBe("MAIN_MENU");
    expect(cooldownBlocked?.reply.body).toContain("wait 3 hours");
    expect(cooldownBlocked?.reply.body).toContain("+1-555-0100");
    expect(cooldownBlocked?.reply.body).not.toContain("That time is no longer available");
  });

  it("escalates calmly to clinic front-desk handoff after repeated ambiguous replies without mutating slots", async () => {
    await ctx.clinic.save(ctx.credentials.admin, { ...configuration(), phone: "+1-555-0100", email: "desk@clinic.example" });
    const phone = "+919876543262", email = "handoff-flow@example.test";
    const chat = whatsappConversation(phone);

    // 1st unrecognized message preserves #53 menu fallback; 2nd escalates to calm front-desk handoff.
    const firstUnknown = await chat.message("can you prescribe medicine?");
    expect(firstUnknown?.reply.body).toContain("didn’t recognize");
    const handoff = await chat.message("still need help with billing");
    expect(handoff?.state).toBe("MAIN_MENU");
    expect(handoff?.reply.type).toBe("buttons");
    expect(handoff?.reply.body).toContain("front desk");
    expect(handoff?.reply.body).toContain("+1-555-0100");

    // Repeated ambiguous replies at CONFIRMING_BOOKING escalate to handoff without booking the slot.
    await chat.message("book");
    await chat.message("Handoff Patient");
    await chat.message(email);
    const dates = await chat.message("0000");
    const dateRow = dates?.reply.type === "list" ? dates.reply.rows.find((row) => /^D:\d/.test(row.id)) : undefined;
    const times = await chat.message(dateRow!.id);
    const slotRow = times?.reply.type === "list" ? times.reply.rows.find((row) => row.id.startsWith("S:")) : undefined;
    await chat.message(slotRow!.id);

    expect((await chat.message("maybe"))?.reply.body).toContain("Choose Confirm + updates");
    const confirmHandoff = await chat.message("not sure");
    expect(confirmHandoff?.state).toBe("CONFIRMING_BOOKING");
    expect(confirmHandoff?.reply.body).toContain("front desk");
    expect(await ctx.counts()).toEqual([0, 0, 0, 0]);
  });

  it("records failed META_190 chat replies for token health and clears automatically after a later accepted reply", async () => {
    let now = new Date("2026-11-10T10:00:00Z");
    const testClock = () => now;
    const waBooking = createBookingService(
      ctx.database.db,
      { ...ctx.identity.access, requirePatientAccess: createPatientBookingAccess(ctx.identity.patient) },
      ctx.protection,
      testClock,
      whatsappBookingEvents,
    );
    let shouldFail = true;
    const send = vi.fn(async () => {
      if (shouldFail) throw new MetaConversationSendError(401, 190, 463);
    });
    const flow = createWhatsAppConversationService(
      ctx.database.db,
      waBooking,
      createSlotAvailabilityService(ctx.database.db, testClock),
      ctx.identity.patient,
      { send },
      ctx.protectionKey,
      testClock,
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(flow.process("+919876543299", randomUUID(), "Hi")).rejects.toThrow("WHATSAPP_REPLY_FAILED");
    } finally {
      warn.mockRestore();
    }

    const eventsAfterFailure = await ctx.database.db.select().from(whatsappReplyEvents);
    expect(eventsAfterFailure.some((e) => e.status === "failed" && e.errorCode === "META_190" && e.messageKind === "buttons")).toBe(true);
    await expect(readWhatsAppTokenHealth(ctx.database.db, {}, now)).resolves.toMatchObject({
      state: "expired",
      source: "provider_error",
      errorCode: "META_190",
    });

    shouldFail = false;
    now = new Date("2026-11-10T10:15:00Z");
    await flow.process("+919876543299", randomUUID(), "Hi");

    await expect(readWhatsAppTokenHealth(ctx.database.db, {}, now)).resolves.toEqual({ state: "ok" });
  });
});
