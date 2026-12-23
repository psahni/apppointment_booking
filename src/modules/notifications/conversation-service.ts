import "server-only";
import { and, asc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import type { ApplicationDatabase } from "@/db/connection";
import { patientSession, patientUser, patientWhatsappIdentities } from "@/db/schema/auth";
import { appointments, bookingAudit, bookingRequests } from "@/db/schema/booking";
import { whatsappConversations, whatsappPatientLinks, whatsappReplyEvents, whatsappWebhookMessages } from "@/db/schema/notifications";
import { readClinicConfiguration } from "@/modules/clinic/repository";
import { cancellationCooldownUntil, isLateCancellation } from "@/modules/booking/cancellation-policy";
import { BookingError, type WhatsAppBookingPrincipal } from "@/modules/booking/models";
import { cancelWhatsAppAppointment, readWhatsAppCancellableAppointments } from "@/modules/booking/patient-cancellation";
import type { createBookingService } from "@/modules/booking/service";
import {
  createWhatsAppIdentityCrypto,
  parseWhatsAppLoginCode,
  resolveOrCreateWhatsAppPatient,
  verifyWhatsAppLoginChallenge,
} from "@/modules/identity/whatsapp-login";
import type { createSlotAvailabilityService } from "@/modules/scheduling/slots";
import { createWhatsAppConversationVault } from "./conversation-vault";
import { isStaleInteractiveId, parseDateInput, parseSlotInput } from "./conversation-parser";
import {
  bookingSummaryMessage,
  cancellationListMessage,
  cancellationRequest,
  cancelledMessage,
  confirmCancellationMessage,
  confirmationBody,
  datesMessage,
  emailSchema,
  greetings,
  handoffMessage,
  menuMessage as menu,
  nameSchema,
  noUpcomingCancellationsMessage,
  numberReplacementMessage,
  shortDate,
  supportMessage,
  textMessage as text,
  timesMessage,
  unrecognizedMenuMessage,
  unsupportedMessageTypeFallback,
  visitTypesMessage,
  withClinicContact,
} from "./conversation-messages";
import { MetaConversationSendError, type ConversationMessage, type ConversationSender } from "./meta-conversation";

type State = "MAIN_MENU" | "WAITING_FOR_NAME" | "WAITING_FOR_EMAIL" | "WAITING_FOR_CODE" | "CONFIRMING_NUMBER_REPLACEMENT" | "SELECTING_VISIT_TYPE" | "SELECTING_DATE" | "SELECTING_SLOT" | "CONFIRMING_BOOKING" | "BOOKING_COMPLETED" | "SUPPORT_REQUESTED" | "SELECTING_CANCELLATION" | "CONFIRMING_CANCELLATION";
type Data = { phone: string; name?: string; email?: string; patientUserId?: string; patientSessionId?: string; senderHash?: string; linkHash?: string; previousLinkHash?: string; visitTypeId?: string; visitTypeName?: string; visitTypeDurationMinutes?: number; date?: string; dateNextCursor?: string; startsAt?: string; requestId?: string; slotPage?: number; lastInboundId?: string; lastReply?: ConversationMessage;
  intent?: "cancel"; cancellationOffset?: number; cancellation?: { appointmentId: string; confirmationId: string; startsAt?: string }; ambiguousAttempts?: number;
};
type PatientAuthApi = {
  api: {
    sendVerificationOTP(input: { body: { email: string; type: "sign-in" } }): Promise<unknown>;
    signInEmailOTP(input: { body: { email: string; otp: string; name?: string } }): Promise<{ token: string; user: { id: string; email: string } }>;
  };
};
type BookingService = Pick<ReturnType<typeof createBookingService>, "bookForWhatsApp">;
type Slots = Pick<ReturnType<typeof createSlotAvailabilityService>, "read">;
const DAY_MS = 86_400_000;
type Transaction = Parameters<Parameters<ApplicationDatabase["transaction"]>[0]>[0];
const SESSION_MS = 30 * 60_000;
const CANCELLATION_PAGE_SIZE = 9;
const HANDOFF_THRESHOLD = 2;
type CancellableAppointment = Awaited<ReturnType<typeof readWhatsAppCancellableAppointments>>[number];

export function createWhatsAppConversationService(
  db: ApplicationDatabase,
  booking: BookingService,
  slots: Slots,
  patientAuth: PatientAuthApi,
  sender: ConversationSender,
  encodedKey: string | undefined,
  clock = () => new Date(),
  uuid = () => crypto.randomUUID(),
  stateDb = db,
) {
  const vault = createWhatsAppConversationVault(encodedKey);
  const identityCrypto = createWhatsAppIdentityCrypto(encodedKey);

  async function clinicContact() {
    const clinic = await readClinicConfiguration(db);
    return clinic?.phone ? `Clinic support: ${clinic.phone}`
      : clinic?.email ? `Clinic support: ${clinic.email}` : "";
  }

  async function supportReply(): Promise<ConversationMessage> {
    return supportMessage(await readClinicConfiguration(db));
  }

  async function completedAppointment(data: Data) {
    if (!data.patientUserId || !data.requestId) return undefined;
    // The request record also identifies bookings completed before this reply changed.
    const [appointment] = await db.select({
      id: appointments.id, startsAt: appointments.startsAt, timezone: appointments.timezone, status: appointments.status,
    }).from(bookingRequests).innerJoin(appointments, eq(appointments.id, bookingRequests.appointmentId))
      .where(and(eq(bookingRequests.actorKind, "patient"), eq(bookingRequests.actorId, data.patientUserId),
        eq(bookingRequests.requestId, data.requestId), eq(appointments.whatsappNumberVerified, true))).limit(1);
    return appointment;
  }

  async function dateChoices(startDate?: string, visitTypeId?: string) {
    const options = visitTypeId ? { visitTypeId } : undefined;
    const first = await slots.read(startDate, options);
    if (!first.configured || first.noAvailableDates) return { first, days: [] as { date: string; available: number }[] };
    const days: { date: string; available: number }[] = [];
    let cursor = Date.parse(`${startDate ?? first.today}T00:00:00Z`);
    for (; cursor <= Date.parse(`${first.lastDate}T00:00:00Z`) && days.length < 8; cursor += DAY_MS) {
      const date = new Date(cursor).toISOString().slice(0, 10);
      const view = await slots.read(date, options), available = view.slots.filter((slot) => slot.availability === "available").length;
      if (available) days.push({ date, available });
    }
    return { first, days, nextCursor: cursor <= Date.parse(`${first.lastDate}T00:00:00Z`) ? new Date(cursor).toISOString().slice(0, 10) : undefined };
  }

  async function openDates(data: Data): Promise<ConversationMessage> {
    const choices = await dateChoices(undefined, data.visitTypeId).catch(() => null);
    data.dateNextCursor = choices?.nextCursor;
    if (!choices) return text("Dates are temporarily unavailable. Send View dates to try again.");
    return choices.days.length ? datesMessage(choices.days, choices.nextCursor) : text("There are no available appointment times right now. Send Cancel to return to the main menu.");
  }

  async function openBookingStart(data: Data): Promise<{ state: "SELECTING_VISIT_TYPE" | "SELECTING_DATE"; reply: ConversationMessage }> {
    const first = await slots.read().catch(() => null);
    const activeVisitTypes = first?.visitTypes ?? [];
    delete data.date;
    delete data.dateNextCursor;
    delete data.startsAt;
    delete data.requestId;
    delete data.slotPage;
    if (activeVisitTypes.length > 1) {
      delete data.visitTypeId;
      delete data.visitTypeName;
      delete data.visitTypeDurationMinutes;
      return { state: "SELECTING_VISIT_TYPE", reply: visitTypesMessage(activeVisitTypes) };
    }
    if (activeVisitTypes.length === 1) {
      data.visitTypeId = activeVisitTypes[0].id;
      data.visitTypeName = activeVisitTypes[0].name;
      data.visitTypeDurationMinutes = activeVisitTypes[0].durationMinutes;
    } else {
      delete data.visitTypeId;
      delete data.visitTypeName;
      delete data.visitTypeDurationMinutes;
    }
    return { state: "SELECTING_DATE", reply: await openDates(data) };
  }

  function verifiedPrincipal(data: Data): WhatsAppBookingPrincipal | null {
    if (!data.patientUserId) return null;
    if (data.senderHash) return { userId: data.patientUserId, senderHash: data.senderHash };
    if (data.email && data.linkHash) return { userId: data.patientUserId, linkHash: data.linkHash, email: data.email };
    return data.patientSessionId ? { userId: data.patientUserId, sessionId: data.patientSessionId } : null;
  }

  async function verifyCode(email: string, otp: string, name: string | undefined, now: Date) {
    let result: Awaited<ReturnType<PatientAuthApi["api"]["signInEmailOTP"]>>;
    try {
      result = await patientAuth.api.signInEmailOTP({ body: { email, otp, name } });
    } catch {
      return null;
    }
    const [session] = await db.select({ id: patientSession.id, userId: patientSession.userId }).from(patientSession)
      .innerJoin(patientUser, eq(patientUser.id, patientSession.userId))
      .where(and(eq(patientSession.token, result.token), eq(patientSession.userId, result.user.id),
        eq(patientUser.email, email), eq(patientUser.emailVerified, true), gt(patientSession.expiresAt, now))).limit(1);
    return session;
  }

  async function transition(tx: Transaction, senderHash: string, phone: string, messageId: string, incoming: string, now: Date, unsupported = false) {
    await tx.insert(whatsappConversations).values({ senderHash, state: "MAIN_MENU", payloadCiphertext: vault.encrypt(senderHash, { phone }), expiresAt: new Date(now.getTime() + SESSION_MS), updatedAt: now }).onConflictDoNothing();
    const [row] = await tx.select().from(whatsappConversations).where(eq(whatsappConversations.senderHash, senderHash)).for("update");
    const accepted = await tx.insert(whatsappWebhookMessages).values({ messageId, receivedAt: now }).onConflictDoNothing().returning({ messageId: whatsappWebhookMessages.messageId });
    let state = row.state as State;
    let data = vault.decrypt<Data>(senderHash, row.payloadCiphertext);
    if (!accepted.length) {
      if (data.lastInboundId !== messageId || !data.lastReply) return null;
      return { state, data, reply: data.lastReply, duplicate: true };
    }
    if (row.expiresAt <= now) {
      if (state === "BOOKING_COMPLETED") {
        delete data.linkHash;
        delete data.patientSessionId;
      } else {
        state = "MAIN_MENU";
        data = { phone };
      }
    }
    const [phoneIdentity] = await tx
      .select({ patientUserId: patientWhatsappIdentities.patientUserId, userName: patientUser.name })
      .from(patientWhatsappIdentities)
      .innerJoin(patientUser, eq(patientUser.id, patientWhatsappIdentities.patientUserId))
      .where(eq(patientWhatsappIdentities.senderHash, senderHash))
      .limit(1);
    const savedName = phoneIdentity?.userName && phoneIdentity.userName !== "WhatsApp Patient"
      ? phoneIdentity.userName
      : undefined;
    if (phoneIdentity) {
      data.patientUserId = phoneIdentity.patientUserId;
      data.senderHash = senderHash;
    }
    const startBookingFlow = async (): Promise<{ state: State; reply: ConversationMessage }> => {
      if (phoneIdentity && savedName) {
        data = { phone, name: savedName, patientUserId: phoneIdentity.patientUserId, senderHash };
        return openBookingStart(data);
      }
      data = { phone, patientUserId: data.patientUserId, senderHash: data.senderHash };
      return {
        state: "WAITING_FOR_NAME",
        reply: text("What name should we use for your appointment? Send Cancel to return to the main menu."),
      };
    };

    const normalized = incoming.trim(), command = normalized.toLowerCase();
    const cancellationCommand = command.replace(/[.!?]+$/, "").trimEnd().replace(/\s+/g, " ");
    const bareCancel = cancellationCommand === "cancel";
    const wantsCancellation = command === "cancel_appointment" ||
      ((!bareCancel || state === "BOOKING_COMPLETED") && cancellationRequest.test(cancellationCommand));
    const keepAppointment = command === "keep_appointment" || command.replace(/\*/g, "").replace(/\s+/g, " ") === "keep appointment";
    const canCancelUpcoming = async () => {
      const principal = verifiedPrincipal(data);
      if (!principal) return false;
      try { return (await readWhatsAppCancellableAppointments(tx, principal, now)).length > 0; }
      catch (error) {
        if (error instanceof BookingError && error.code === "SIGN_IN_REQUIRED") return false;
        throw error;
      }
    };
    const showMenu = async () => menu(await canCancelUpcoming());
    const showUnrecognizedMenu = async () => unrecognizedMenuMessage(await canCancelUpcoming());
    const resetAmbiguity = () => { delete data.ambiguousAttempts; };
    const recordAmbiguity = () => { data.ambiguousAttempts = (data.ambiguousAttempts ?? 0) + 1; return data.ambiguousAttempts; };
    const handoffReply = async () => handoffMessage(await readClinicConfiguration(db), await canCancelUpcoming());
    const inCancellationCooldown = async (patientUserId: string) => {
      const cancellations = await tx.select({ at: bookingAudit.createdAt }).from(bookingAudit)
        .innerJoin(appointments, eq(appointments.id, bookingAudit.appointmentId))
        .where(and(eq(appointments.doctorId, 1), eq(appointments.patientUserId, patientUserId),
          eq(appointments.status, "cancelled"),
          eq(bookingAudit.action, "cancelled"), eq(bookingAudit.actorKind, "patient"), eq(bookingAudit.actorId, patientUserId)))
        .orderBy(asc(bookingAudit.createdAt), asc(bookingAudit.id));
      return clock().getTime() < cancellationCooldownUntil(cancellations.map((c) => c.at));
    };
    const availableDaysFrom = async (dates: string[]) => {
      const days: { date: string; available: number }[] = [];
      const options = data.visitTypeId ? { visitTypeId: data.visitTypeId } : undefined;
      for (const date of dates) {
        const view = await slots.read(date, options).catch(() => null);
        const available = view?.slots.filter((slot) => slot.availability === "available").length ?? 0;
        if (available) days.push({ date, available });
      }
      return days;
    };
    const resetNoAppointments = () => {
      data = { phone, patientUserId: data.patientUserId, senderHash: data.senderHash };
      state = "MAIN_MENU";
      return noUpcomingCancellationsMessage();
    };
    const confirmCancellation = (appointment: CancellableAppointment): ConversationMessage => {
      const confirmationId = uuid();
      const late = isLateCancellation(appointment.startsAt, now);
      data.cancellation = { appointmentId: appointment.id, confirmationId, startsAt: appointment.startsAt.toISOString() };
      resetAmbiguity();
      state = "CONFIRMING_CANCELLATION";
      return confirmCancellationMessage(appointment.startsAt.toISOString(), appointment.timezone, confirmationId, late);
    };
    const openCancellation = async (offset = 0): Promise<ConversationMessage> => {
      const principal = verifiedPrincipal(data);
      if (!principal) return resetNoAppointments();
      delete data.intent;
      delete data.cancellation;
      resetAmbiguity();
      try {
        const choices = await readWhatsAppCancellableAppointments(tx, principal, now, { offset, limit: CANCELLATION_PAGE_SIZE + 1 });
        if (!choices.length && offset > 0) return openCancellation();
        if (!choices.length) {
          state = "MAIN_MENU";
          return noUpcomingCancellationsMessage();
        }
        if (offset === 0 && choices.length === 1) return confirmCancellation(choices[0]);
        state = "SELECTING_CANCELLATION";
        data.cancellationOffset = offset;
        return cancellationListMessage(choices, CANCELLATION_PAGE_SIZE);
      } catch (error) {
        if (error instanceof BookingError && error.code === "SIGN_IN_REQUIRED") return resetNoAppointments();
        throw error;
      }
    };
    let reply: ConversationMessage;
    if (unsupported) {
      reply = unsupportedMessageTypeFallback();
    } else if (keepAppointment) {
      resetAmbiguity();
      if (state === "SELECTING_CANCELLATION" || state === "CONFIRMING_CANCELLATION") {
        delete data.cancellation;
        state = "MAIN_MENU";
        reply = { ...await showMenu(), body: "Cancellation stopped. I didn’t cancel your appointment." };
      } else reply = text("There’s no cancellation in progress. Send Menu to see your options.");
    } else if (wantsCancellation) {
      reply = await openCancellation();
    } else if (state === "SELECTING_CANCELLATION" || state === "CONFIRMING_CANCELLATION") {
      const principal = verifiedPrincipal(data);
      if (bareCancel || greetings.has(command) || ["restart", "start over"].includes(command)) {
        delete data.cancellation;
        resetAmbiguity();
        state = "MAIN_MENU";
        reply = await showMenu();
      } else if (/^\d{4,6}$/.test(normalized)) return null;
      else if (!principal) reply = resetNoAppointments();
      else if (state === "SELECTING_CANCELLATION" && normalized === "C:MORE") {
        reply = await openCancellation((data.cancellationOffset ?? 0) + CANCELLATION_PAGE_SIZE);
      } else if (state === "SELECTING_CANCELLATION" && normalized.startsWith("C:SELECT:")) {
        const appointmentId = z.uuid().safeParse(normalized.slice("C:SELECT:".length));
        try {
          const [selected] = appointmentId.success
            ? await readWhatsAppCancellableAppointments(tx, principal, now, { appointmentId: appointmentId.data })
            : [];
          reply = selected ? confirmCancellation(selected) : await openCancellation();
        } catch (error) {
          if (!(error instanceof BookingError) || error.code !== "SIGN_IN_REQUIRED") throw error;
          reply = resetNoAppointments();
        }
      } else if (state === "CONFIRMING_CANCELLATION" && data.cancellation && normalized === `C:CONFIRM:${data.cancellation.confirmationId}`) {
        try {
          const startsAt = data.cancellation.startsAt;
          await cancelWhatsAppAppointment(tx, principal, data.cancellation.appointmentId, clock);
          const late = startsAt ? isLateCancellation(new Date(startsAt), clock()) : false;
          const cooldown = await inCancellationCooldown(principal.userId);
          const contact = cooldown ? await clinicContact() : "";
          delete data.cancellation;
          resetAmbiguity();
          state = "MAIN_MENU";
          reply = cancelledMessage({ late, cooldown, contact });
        } catch (error) {
          if (!(error instanceof BookingError)) throw error;
          if (error.code === "SIGN_IN_REQUIRED") reply = resetNoAppointments();
          else if (["APPOINTMENT_NOT_FOUND", "CANCELLATION_NOT_ALLOWED"].includes(error.code)) {
            delete data.cancellation;
            resetAmbiguity();
            state = "MAIN_MENU";
            reply = withClinicContact("This appointment can no longer be cancelled here.", await clinicContact());
          } else throw error;
        }
      } else if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
        reply = await handoffReply();
      } else if (state === "SELECTING_CANCELLATION") {
        const attempts = data.ambiguousAttempts;
        reply = await openCancellation(data.cancellationOffset ?? 0);
        data.ambiguousAttempts = attempts;
      } else {
        reply = text("Use the latest confirmation buttons to confirm cancellation or keep the appointment. Send Menu to go back.");
      }
    } else if (state === "BOOKING_COMPLETED") {
      const appointment = await completedAppointment(data);
      if (appointment?.status === "cancelled") {
        resetAmbiguity();
        state = "MAIN_MENU"; reply = await showMenu();
      } else if (command === "book" || normalized === "book_appointment") {
        const next = await startBookingFlow();
        state = next.state;
        reply = next.reply;
      } else if (command === "cancel_booking") {
        resetAmbiguity();
        reply = withClinicContact("You can cancel your appointment in My appointments on the booking website or contact the clinic.", await clinicContact());
      } else if (normalized === "support" || normalized === "contact_support") {
        resetAmbiguity();
        reply = await supportReply();
      } else if (greetings.has(command) || ["restart", "start over"].includes(command)) {
        resetAmbiguity();
        reply = await showMenu();
      } else if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
        reply = await handoffReply();
      } else {
        reply = await showUnrecognizedMenu();
      }
    } else if (command === "menu" || (greetings.has(command) && state !== "WAITING_FOR_NAME")) {
      state = "MAIN_MENU";
      data = { phone, email: data.email, patientUserId: data.patientUserId, senderHash: data.senderHash, linkHash: data.linkHash, patientSessionId: data.patientSessionId };
      reply = await showMenu();
    } else if (bareCancel || ["restart", "start over"].includes(command) || normalized === "cancel_booking") {
      state = "MAIN_MENU"; data = { phone, patientUserId: data.patientUserId, senderHash: data.senderHash }; reply = await showMenu();
    } else if (state === "MAIN_MENU") {
      if (command === "book" || normalized === "book_appointment") {
        const next = await startBookingFlow();
        state = next.state;
        reply = next.reply;
      } else if (normalized === "support" || normalized === "contact_support") {
        resetAmbiguity();
        state = "SUPPORT_REQUESTED";
        reply = await supportReply();
      } else if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
        reply = await handoffReply();
      } else reply = await showUnrecognizedMenu();
    } else if (state === "SUPPORT_REQUESTED") {
      if (command === "book" || normalized === "book_appointment") {
        const next = await startBookingFlow();
        state = next.state;
        reply = next.reply;
      } else { state = "MAIN_MENU"; data = { phone, patientUserId: data.patientUserId, senderHash: data.senderHash }; reply = await showUnrecognizedMenu(); }
    } else if (state === "WAITING_FOR_NAME") {
      if (isStaleInteractiveId(normalized)) {
        reply = recordAmbiguity() >= HANDOFF_THRESHOLD
          ? await handoffReply()
          : text("That button is from an earlier step. Please enter your name (up to 100 characters), or send Cancel to return to the main menu.");
      } else {
        const name = nameSchema.safeParse(normalized);
        if (!name.success) reply = text("Please enter your name (up to 100 characters).");
        else {
          resetAmbiguity();
          data.name = name.data;
          const patient = await resolveOrCreateWhatsAppPatient(tx, identityCrypto, {
            phone,
            name: name.data,
            now,
            preferredUserId: data.patientUserId,
          });
          data.patientUserId = patient.userId;
          data.senderHash = patient.senderHash;
          const next = await openBookingStart(data);
          state = next.state;
          reply = next.reply;
        }
      }
    } else if (state === "WAITING_FOR_EMAIL") {
      if (isStaleInteractiveId(normalized)) {
        reply = recordAmbiguity() >= HANDOFF_THRESHOLD
          ? await handoffReply()
          : text("That button is from an earlier step. Please enter a valid email address, or send Cancel to stop.");
      } else {
        const email = emailSchema.safeParse(normalized);
        if (!email.success) reply = text("Please enter a valid email address.");
        else {
          resetAmbiguity();
          const linkHash = vault.linkHash(phone, email.data);
          const [linked] = await tx.select({ userId: patientUser.id }).from(patientUser)
            .innerJoin(whatsappPatientLinks, eq(whatsappPatientLinks.patientUserId, patientUser.id))
            .where(and(eq(patientUser.email, email.data), eq(patientUser.emailVerified, true),
              eq(whatsappPatientLinks.linkHash, linkHash)));
          if (linked) {
            data = { phone, name: data.name, intent: data.intent, email: email.data, patientUserId: linked.userId, linkHash };
            if (data.intent === "cancel") reply = await openCancellation();
            else {
              const next = await openBookingStart(data);
              state = next.state;
              reply = next.reply;
            }
          } else {
            try {
              await patientAuth.api.sendVerificationOTP({ body: { email: email.data, type: "sign-in" } });
              data = { phone, name: data.name, intent: data.intent, email: email.data };
              state = "WAITING_FOR_CODE";
              reply = text("Enter the one-time verification code for that email within five minutes. Send Cancel to stop.");
            } catch { reply = text("Email verification is temporarily unavailable. Please try again later or contact the clinic."); }
          }
        }
      }
    } else if (state === "WAITING_FOR_CODE") {
      if (!data.email || !/^\d{4,6}$/.test(normalized)) {
        reply = isStaleInteractiveId(normalized) && recordAmbiguity() >= HANDOFF_THRESHOLD
          ? await handoffReply()
          : text("Enter the verification code for your email, or send Cancel to start over.");
      } else {
        const session = await verifyCode(data.email, normalized, data.name, now);
        if (!session) {
          state = "WAITING_FOR_EMAIL";
          reply = text("That code is invalid or expired. Request a new one by sending your email again, or send Cancel to start over.");
        } else {
          resetAmbiguity();
          data.patientUserId = session.userId;
          data.patientSessionId = session.id;
          const linkHash = vault.linkHash(phone, data.email);
          await tx.insert(whatsappPatientLinks).values({ patientUserId: session.userId, linkHash, verifiedAt: now }).onConflictDoNothing();
          const [link] = await tx.select().from(whatsappPatientLinks).where(eq(whatsappPatientLinks.patientUserId, session.userId));
          if (link?.linkHash === linkHash) data.linkHash = linkHash;
          if (data.intent === "cancel") {
            reply = await openCancellation();
          } else if (link?.linkHash === linkHash) {
            const next = await openBookingStart(data);
            state = next.state;
            reply = next.reply;
          } else {
            data.previousLinkHash = link?.linkHash;
            state = "CONFIRMING_NUMBER_REPLACEMENT";
            reply = numberReplacementMessage();
          }
        }
      }
    } else if (state === "CONFIRMING_NUMBER_REPLACEMENT") {
      if ((normalized === "replace_number" || normalized === "keep_number") && data.patientUserId && data.email && data.patientSessionId) {
        resetAmbiguity();
        if (normalized === "replace_number") {
          const [session] = await tx.select({ id: patientSession.id }).from(patientSession)
            .innerJoin(patientUser, eq(patientUser.id, patientSession.userId))
            .where(and(eq(patientSession.id, data.patientSessionId), eq(patientSession.userId, data.patientUserId),
              eq(patientUser.email, data.email), eq(patientUser.emailVerified, true), gt(patientSession.expiresAt, now)));
          if (!session || !data.previousLinkHash) {
            data = { phone, name: data.name };
            state = "WAITING_FOR_EMAIL";
            reply = text("Your verification is no longer current. Enter your email to verify again.");
          } else {
            const replacementHash = vault.linkHash(phone, data.email);
            const [updated] = await tx.update(whatsappPatientLinks).set({ linkHash: replacementHash, verifiedAt: now })
              .where(and(eq(whatsappPatientLinks.patientUserId, data.patientUserId), eq(whatsappPatientLinks.linkHash, data.previousLinkHash)))
              .returning({ userId: whatsappPatientLinks.patientUserId });
            if (!updated) {
              data = { phone, name: data.name };
              state = "WAITING_FOR_EMAIL";
              reply = text("The linked number changed. Enter your email to verify again.");
            } else {
              data.linkHash = replacementHash;
              const next = await openBookingStart(data);
              state = next.state;
              reply = next.reply;
            }
          }
        } else {
          const next = await openBookingStart(data);
          state = next.state;
          reply = next.reply;
        }
        delete data.previousLinkHash;
      } else if (/^\d{4,6}$/.test(normalized)) return null;
      else if (recordAmbiguity() >= HANDOFF_THRESHOLD) reply = await handoffReply();
      else reply = text("Choose Replace number, Keep linked number, or Cancel.");
    } else if (state === "SELECTING_VISIT_TYPE") {
      if (/^\d{4,6}$/.test(normalized)) return null;
      const first = await slots.read().catch(() => null);
      const activeVisitTypes = first?.visitTypes ?? [];
      if (activeVisitTypes.length <= 1) {
        const next = await openBookingStart(data);
        state = next.state;
        reply = next.reply;
      } else if (normalized.startsWith("VT:")) {
        const selectedId = normalized.slice(3);
        const matched = activeVisitTypes.find((type) => type.id === selectedId);
        if (matched) {
          resetAmbiguity();
          data.visitTypeId = matched.id;
          data.visitTypeName = matched.name;
          data.visitTypeDurationMinutes = matched.durationMinutes;
          state = "SELECTING_DATE";
          reply = await openDates(data);
        } else {
          reply = visitTypesMessage(activeVisitTypes, "That visit type is no longer available. Please choose an active visit type, or send Cancel to return to the main menu.");
        }
      } else if (isStaleInteractiveId(normalized)) {
        reply = recordAmbiguity() >= HANDOFF_THRESHOLD
          ? await handoffReply()
          : visitTypesMessage(activeVisitTypes, "That button is from an earlier step. Please choose a visit type from the list, or send Cancel to return to the main menu.");
      } else {
        const matched = activeVisitTypes.find((type) => type.name.toLowerCase() === command);
        if (matched) {
          resetAmbiguity();
          data.visitTypeId = matched.id;
          data.visitTypeName = matched.name;
          data.visitTypeDurationMinutes = matched.durationMinutes;
          state = "SELECTING_DATE";
          reply = await openDates(data);
        } else if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
          reply = await handoffReply();
        } else {
          reply = visitTypesMessage(activeVisitTypes, "Please choose a visit type from the list, or send Cancel to return to the main menu.");
        }
      }
    } else if (state === "SELECTING_DATE") {
      // A second code can arrive after the first advanced this chat. Keep its date reply cached.
      if (/^\d{4,6}$/.test(normalized)) return null;
      const slotOptions = data.visitTypeId ? { visitTypeId: data.visitTypeId } : undefined;
      if (normalized.startsWith("D:MORE:")) {
        resetAmbiguity();
        const cursor = normalized.slice("D:MORE:".length), choices = await dateChoices(cursor, data.visitTypeId);
        data.dateNextCursor = choices.nextCursor;
        reply = choices.days.length ? datesMessage(choices.days, choices.nextCursor) : text("There are no more available dates. Send Cancel to return to the main menu.");
      } else if (normalized.startsWith("D:")) {
        resetAmbiguity();
        const date = normalized.slice(2);
        const view = date ? await slots.read(date, slotOptions).catch(() => null) : null;
        const available = view?.slots.filter((slot) => slot.availability === "available") ?? [];
        if (!view || !available.length) {
          const choices = await dateChoices(undefined, data.visitTypeId); data.dateNextCursor = choices.nextCursor; reply = choices.days.length ? datesMessage(choices.days, choices.nextCursor) : text("No appointment times are currently available. Send Cancel to return to the main menu.");
        } else {
          data.date = date; data.slotPage = 0; state = "SELECTING_SLOT";
          reply = timesMessage(date, view.timezone, available, 0);
        }
      } else if (isStaleInteractiveId(normalized)) {
        if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
          reply = await handoffReply();
        } else {
          const choices = await dateChoices(undefined, data.visitTypeId);
          data.dateNextCursor = choices.nextCursor;
          reply = choices.days.length
            ? datesMessage(choices.days, choices.nextCursor, "That button is from an earlier step. Please choose an available date from the list, or send Cancel to return to the main menu.")
            : text("No appointment times are currently available. Send Cancel to return to the main menu.");
        }
      } else {
        const choices = await dateChoices(undefined, data.visitTypeId);
        data.dateNextCursor = choices.nextCursor;
        if (!choices.first.configured || choices.first.noAvailableDates) {
          reply = text("No appointment times are currently available. Send Cancel to return to the main menu.");
        } else {
          const parsed = parseDateInput(normalized, { today: choices.first.today, lastDate: choices.first.lastDate });
          if (parsed.kind === "exact") {
            resetAmbiguity();
            const view = await slots.read(parsed.date, slotOptions).catch(() => null);
            const available = view?.slots.filter((slot) => slot.availability === "available") ?? [];
            if (view && available.length) {
              data.date = parsed.date; data.slotPage = 0; state = "SELECTING_SLOT";
              reply = timesMessage(parsed.date, view.timezone, available, 0,
                `Available times on ${shortDate(parsed.date)} (${view.timezone}). Choose a time to review before confirming, or send Cancel to return to the main menu.`);
            } else {
              reply = choices.days.length
                ? datesMessage(choices.days, choices.nextCursor, `No appointment times are available on ${shortDate(parsed.date)}. Please choose one of these available dates, or send Cancel to return to the main menu.`)
                : text("No appointment times are currently available. Send Cancel to return to the main menu.");
            }
          } else if (parsed.kind === "out_of_range") {
            resetAmbiguity();
            const reason = parsed.reason === "past"
              ? `${shortDate(parsed.date)} is in the past.`
              : `${shortDate(parsed.date)} is outside our current booking window.`;
            reply = choices.days.length
              ? datesMessage(choices.days, choices.nextCursor, `${reason} Please choose an available date from the list, or send Cancel to return to the main menu.`)
              : text(`${reason} No appointment times are currently available. Send Cancel to return to the main menu.`);
          } else if (parsed.kind === "ambiguous") {
            if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
              reply = await handoffReply();
            } else if (parsed.reason === "weekday" && parsed.candidates?.length) {
              const candidateDays = await availableDaysFrom(parsed.candidates);
              reply = candidateDays.length
                ? datesMessage(candidateDays, undefined, "Which date did you mean? Please choose an available date below, or send Cancel to return to the main menu.")
                : choices.days.length
                  ? datesMessage(choices.days, choices.nextCursor, "None of those upcoming dates have open slots. Please choose an available date from the list, or send Cancel to return to the main menu.")
                  : text("No appointment times are currently available. Send Cancel to return to the main menu.");
            } else {
              reply = choices.days.length
                ? datesMessage(choices.days, choices.nextCursor, "That date is a bit unclear. Please choose a specific available date from the list, or send Cancel to return to the main menu.")
                : text("No appointment times are currently available. Send Cancel to return to the main menu.");
            }
          } else if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
            reply = await handoffReply();
          } else {
            reply = choices.days.length
              ? datesMessage(choices.days, choices.nextCursor, "Please choose an available date from the list, or send Cancel to return to the main menu.")
              : text("No appointment times are currently available. Send Cancel to return to the main menu.");
          }
        }
      }
    } else if (state === "SELECTING_SLOT") {
      const slotOptions = data.visitTypeId ? { visitTypeId: data.visitTypeId } : undefined;
      if (normalized === "S:MORE" || normalized === "S:PREVIOUS") {
        resetAmbiguity();
        const view = data.date ? await slots.read(data.date, slotOptions).catch(() => null) : null;
        const available = view?.slots.filter((choice) => choice.availability === "available") ?? [];
        const page = Math.max(0, (data.slotPage ?? 0) + (normalized === "S:MORE" ? 1 : -1)); data.slotPage = page;
        reply = view && data.date ? timesMessage(data.date, view.timezone, available, page) : text("Please choose an available date again.");
      } else if (normalized.startsWith("S:")) {
        resetAmbiguity();
        const startsAt = normalized.slice(2);
        const view = data.date ? await slots.read(data.date, slotOptions).catch(() => null) : null;
        const slot = view?.slots.find((choice) => choice.startsAt === startsAt && choice.availability === "available");
        if (!slot || !view || !data.name || !verifiedPrincipal(data)) {
          state = "SELECTING_DATE"; const choices = await dateChoices(undefined, data.visitTypeId); data.dateNextCursor = choices.nextCursor; reply = choices.days.length ? datesMessage(choices.days, choices.nextCursor) : text("No appointment times are currently available.");
        } else {
          data.startsAt = slot.startsAt; data.requestId = uuid(); state = "CONFIRMING_BOOKING";
          reply = bookingSummaryMessage(
            data.name,
            slot.startsAt,
            view.timezone,
            data.visitTypeName ? { name: data.visitTypeName, durationMinutes: data.visitTypeDurationMinutes } : undefined,
          );
        }
      } else if (isStaleInteractiveId(normalized)) {
        if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
          reply = await handoffReply();
        } else {
          const view = data.date ? await slots.read(data.date, slotOptions).catch(() => null) : null;
          const available = view?.slots.filter((choice) => choice.availability === "available") ?? [];
          reply = view && data.date && available.length
            ? timesMessage(data.date, view.timezone, available, data.slotPage ?? 0, "That button is from an earlier step. Please choose an available time from the list, or send Cancel to return to the main menu.")
            : text("Please choose an available time from the list, or send Cancel to return to the main menu.");
        }
      } else {
        const view = data.date ? await slots.read(data.date, slotOptions).catch(() => null) : null;
        const available = view?.slots.filter((choice) => choice.availability === "available") ?? [];
        if (!view || !data.date || !available.length) {
          reply = text("Please choose an available time from the list, or send Cancel to return to the main menu.");
        } else {
          const parsed = parseSlotInput(normalized, available, view.timezone);
          if (parsed.kind === "matches") {
            resetAmbiguity();
            reply = timesMessage(
              data.date,
              view.timezone,
              parsed.slots,
              0,
              `Matching times for "${parsed.filterLabel}" on ${shortDate(data.date)} (${view.timezone}). Please choose an available time to review before confirming.`,
            );
          } else if (parsed.kind === "no_match") {
            if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
              reply = await handoffReply();
            } else {
              reply = timesMessage(
                data.date,
                view.timezone,
                available,
                0,
                `No times matched "${parsed.filterLabel}" on ${shortDate(data.date)}. Please choose one of the available times below, or send Cancel to return to the main menu.`,
              );
            }
          } else if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
            reply = await handoffReply();
          } else {
            reply = timesMessage(data.date, view.timezone, available, data.slotPage ?? 0, "Please choose an available time from the list, or send Cancel to return to the main menu.");
          }
        }
      }
    } else if (state === "CONFIRMING_BOOKING") {
      if (normalized === "confirm_updates" || normalized === "confirm_no_updates") {
        resetAmbiguity();
        const principal = verifiedPrincipal(data);
        if (!principal || !data.requestId || !data.startsAt || !data.name) { state = "MAIN_MENU"; data = { phone }; reply = menu(); }
        else {
          const contact = await clinicContact();
          try {
            const receipt = await booking.bookForWhatsApp(principal, {
              requestId: data.requestId,
              startsAt: data.startsAt,
              ...(data.visitTypeId ? { visitTypeId: data.visitTypeId } : {}),
              name: data.name,
              phone,
              whatsappConsent: normalized === "confirm_updates",
            });
            state = "BOOKING_COMPLETED";
            const appointmentsUrl = (() => {
              const base = globalThis.process.env.APP_URL?.trim();
              if (!base) return undefined;
              try { return new URL("/appointments", base).toString(); } catch { return undefined; }
            })();
            reply = withClinicContact(confirmationBody(receipt, appointmentsUrl), contact);
          } catch (error) {
            if (error instanceof BookingError && error.code === "SIGN_IN_REQUIRED") {
              data = { phone, name: data.name };
              state = "MAIN_MENU";
              reply = await showMenu();
            } else if (error instanceof BookingError && error.code === "VISIT_TYPE_UNAVAILABLE") {
              const next = await openBookingStart(data);
              state = next.state;
              reply = next.reply;
            } else if (error instanceof BookingError && error.code === "PATIENT_CANCELLATION_COOLDOWN") {
              delete data.startsAt;
              delete data.requestId;
              state = "MAIN_MENU";
              reply = withClinicContact(error.message, contact);
            } else if (error instanceof BookingError && error.code === "PATIENT_DAILY_LIMIT") {
              delete data.startsAt;
              delete data.requestId;
              state = "SELECTING_DATE";
              const choices = await dateChoices(undefined, data.visitTypeId);
              data.dateNextCursor = choices.nextCursor;
              reply = choices.days.length
                ? datesMessage(choices.days, choices.nextCursor, `${error.message} Choose another available date, or send Cancel to return to the main menu.`)
                : withClinicContact(error.message, contact);
            } else {
              delete data.startsAt;
              delete data.requestId;
              state = "SELECTING_DATE";
              const choices = await dateChoices(undefined, data.visitTypeId);
              data.dateNextCursor = choices.nextCursor;
              reply = choices.days.length
                ? text("That time is no longer available. Please choose another date.")
                : withClinicContact("We could not confirm that time and no other times are available. Please contact the clinic.", contact);
            }
          }
        }
      } else if (recordAmbiguity() >= HANDOFF_THRESHOLD) {
        reply = await handoffReply();
      } else reply = text("Choose Confirm + updates, Confirm only, or Cancel.");
    } else { state = "MAIN_MENU"; data = { phone }; reply = menu(); }

    data.lastInboundId = messageId; data.lastReply = reply;
    const updatedAt = clock();
    await tx.update(whatsappConversations).set({
      state, payloadCiphertext: vault.encrypt(senderHash, data), expiresAt: new Date(updatedAt.getTime() + SESSION_MS), updatedAt,
    }).where(eq(whatsappConversations.senderHash, senderHash));
    return { state, data, reply, duplicate: false };
  }

  async function recordReplyEvent(
    senderHash: string,
    patientUserId: string | undefined,
    reply: ConversationMessage,
    conversationState: State,
    status: "accepted" | "failed",
    errorCode: string | null,
  ) {
    try {
      await stateDb.insert(whatsappReplyEvents).values({
        senderHash,
        patientUserId: patientUserId ?? null,
        messageKind: reply.type,
        conversationState,
        status,
        errorCode,
        createdAt: clock(),
      });
    } catch {
      // Reply audit logging must never break webhook handling or mask Meta send errors.
    }
  }

  async function process(phone: string, messageId: string, incoming: string, options?: { unsupported?: boolean }): Promise<{ state: State; data: Data; reply: ConversationMessage } | null> {
    const senderHash = vault.senderHash(phone);
    const loginCode = !options?.unsupported ? parseWhatsAppLoginCode(incoming) : null;
    if (loginCode) {
      const loginResult = await stateDb.transaction(async (tx) => {
        const now = clock();
        const accepted = await tx.insert(whatsappWebhookMessages).values({ messageId, receivedAt: now }).onConflictDoNothing().returning({ messageId: whatsappWebhookMessages.messageId });
        if (!accepted.length) return null;
        return verifyWhatsAppLoginChallenge(tx, identityCrypto, { phone, code: loginCode, now });
      });
      if (!loginResult) return null;
      const reply = loginResult.verified
        ? text("You’re signed in! Return to your browser tab to continue.")
        : text("That sign-in code has expired or was already used. Return to the website and tap Sign in with WhatsApp to get a new code.");
      const userId = loginResult.verified ? loginResult.userId : undefined;
      try {
        await sender.send(phone, reply);
        await recordReplyEvent(senderHash, userId, reply, "MAIN_MENU", "accepted", null);
      } catch (error) {
        const safeErrorCode = error instanceof MetaConversationSendError
          ? (error.providerCode !== undefined ? `META_${error.providerCode}` : `HTTP_${error.httpStatus}`)
          : "NETWORK_OR_TIMEOUT";
        await recordReplyEvent(senderHash, userId, reply, "MAIN_MENU", "failed", safeErrorCode);
        const code = error instanceof Error && /^META_[A-Z_]+$/.test(error.message) ? error.message : "META_SEND_FAILED";
        const provider = error instanceof MetaConversationSendError
          ? ` http=${error.httpStatus} meta_code=${error.providerCode ?? "unknown"} meta_subcode=${error.providerSubcode ?? "unknown"}`
          : "";
        console.warn(`WhatsApp login reply could not be sent; sender=${senderHash.slice(0, 12)} code=${code}${provider}`);
        throw new Error("WHATSAPP_REPLY_FAILED");
      }
      return {
        state: "MAIN_MENU",
        data: { phone, ...(userId ? { patientUserId: userId, senderHash } : {}) },
        reply,
      };
    }

    // Hold the same sender row until its next state and deduplication receipt commit together.
    const result = await stateDb.transaction((tx) => transition(tx, senderHash, phone, messageId, incoming, clock(), Boolean(options?.unsupported)));
    if (!result) return null;
    const { state, data, reply, duplicate } = result;
    try {
      await sender.send(phone, reply);
      await recordReplyEvent(senderHash, data.patientUserId, reply, state, "accepted", null);
    } catch (error) {
      const safeErrorCode = error instanceof MetaConversationSendError
        ? (error.providerCode !== undefined ? `META_${error.providerCode}` : `HTTP_${error.httpStatus}`)
        : "NETWORK_OR_TIMEOUT";
      await recordReplyEvent(senderHash, data.patientUserId, reply, state, "failed", safeErrorCode);
      const code = error instanceof Error && /^META_[A-Z_]+$/.test(error.message) ? error.message : "META_SEND_FAILED";
      const provider = error instanceof MetaConversationSendError
        ? ` http=${error.httpStatus} meta_code=${error.providerCode ?? "unknown"} meta_subcode=${error.providerSubcode ?? "unknown"}`
        : "";
      console.warn(`WhatsApp conversation reply could not be sent; sender=${senderHash.slice(0, 12)} code=${code}${provider}`);
      throw new Error("WHATSAPP_REPLY_FAILED");
    }
    return duplicate ? null : { state, data, reply };
  }

  return { process };
}
