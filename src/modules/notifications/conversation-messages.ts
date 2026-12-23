import { z } from "zod";
import { formatVisitTypeMeta, type VisitTypeSummary } from "@/modules/clinic/visit-types-model";
import type { ConversationMessage } from "./meta-conversation";

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const nameSchema = z.string().trim().min(1).max(100).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value));

// Match a complete, affirmative request. A match opens the flow and never confirms a cancellation.
export const cancellationRequest = /^(?:(?:i (?:want|need|would like) to|i['’]d like to|(?:can|could|would) (?:i|you)) )?(?:please )?cancel(?: (?:(?:my|the|an?) )?(?:(?:last|next|upcoming) )?appointment)?(?: please)?$/;
export const greetings = new Set(["hi", "hello", "hey", "menu", "start"]);

export function textMessage(body: string): ConversationMessage {
  return { type: "text", body };
}

export function withClinicContact(body: string, contact: string): ConversationMessage {
  return textMessage(contact ? `${body}\n\n${contact}` : body);
}

export function shortDate(date: string) {
  return new Intl.DateTimeFormat("en", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })
    .format(new Date(`${date}T12:00:00Z`));
}

export function shortTime(startsAt: string, timezone: string) {
  return new Intl.DateTimeFormat("en", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" })
    .format(new Date(startsAt));
}

export function menuMessage(canCancel = false): ConversationMessage {
  return {
    type: "buttons",
    body: "Welcome to Nuvortiq Clinic. What would you like to do?",
    buttons: [
      { id: "book", title: "Book appointment" },
      { id: "support", title: "Contact support" },
      ...(canCancel ? [{ id: "cancel_appointment", title: "Cancel appointment" }] : []),
    ],
  };
}

export function unrecognizedMenuMessage(canCancel = false): ConversationMessage {
  return {
    ...menuMessage(canCancel),
    body: "I didn’t recognize that message. Use the buttons below to book an appointment or contact clinic support.",
  };
}

export function unsupportedMessageTypeFallback(): ConversationMessage {
  return textMessage("Sorry, I can only read text messages and menu selections here. Please reply with text or use the menu buttons, or send Menu to start over.");
}

export function supportMessage(clinic: { phone?: string; email?: string } | null): ConversationMessage {
  const methods = [clinic?.phone ? `Phone: ${clinic.phone}` : "", clinic?.email ? `Email: ${clinic.email}` : ""]
    .filter(Boolean)
    .join("\n");
  return {
    type: "buttons",
    body: methods
      ? `Please contact the clinic team:\n${methods}`
      : "The clinic has not configured its phone or email contact yet. Please try again later.",
    buttons: [
      { id: "book", title: "Book appointment" },
      { id: "menu", title: "Main menu" },
    ],
  };
}

export function handoffMessage(
  clinic: { phone?: string; email?: string } | null,
  canCancel = false,
): ConversationMessage {
  const methods = [clinic?.phone ? `Phone: ${clinic.phone}` : "", clinic?.email ? `Email: ${clinic.email}` : ""]
    .filter(Boolean)
    .join("\n");
  const contactNote = methods
    ? `For help from our front desk, reach us directly:\n${methods}`
    : "Please reach out to the clinic front desk directly for further assistance.";
  return {
    type: "buttons",
    body: `I’m having trouble matching that request. In this chat, you can book an appointment, cancel an upcoming appointment, or return to the main menu.\n\n${contactNote}`,
    buttons: [
      { id: "book", title: "Book appointment" },
      { id: "menu", title: "Main menu" },
      ...(canCancel ? [{ id: "cancel_appointment", title: "Cancel appointment" }] : []),
    ],
  };
}

export function confirmationBody(
  visit: { id: string; startsAt: string; timezone: string; visitTypeName?: string | null; durationMinutes?: number },
  appointmentsUrl?: string,
) {
  const visitInfo = visit.visitTypeName
    ? ` Visit type: ${visit.visitTypeName}${visit.durationMinutes ? ` (${visit.durationMinutes} min)` : ""}.`
    : "";
  const webLine = appointmentsUrl ? `\n\nYou can view or manage your appointments on our website: ${appointmentsUrl}` : "";
  return `Your appointment is confirmed for ${shortTime(visit.startsAt, visit.timezone)} (${visit.timezone}).${visitInfo} Reference: ${visit.id.slice(0, 8)}.${webLine}`;
}

export function visitTypesMessage(
  visitTypes: Pick<VisitTypeSummary, "id" | "name" | "durationMinutes" | "feeLabel">[],
  body = "Choose a visit type, or send Cancel to return to the main menu.",
): ConversationMessage {
  const rows = visitTypes.slice(0, 10).map((type) => ({
    id: `VT:${type.id}`,
    title: type.name.slice(0, 24),
    description: formatVisitTypeMeta(type).slice(0, 72),
  }));
  return {
    type: "list",
    body,
    button: "View visit types",
    section: "Visit types",
    rows,
  };
}

export function datesMessage(
  days: { date: string; available: number }[],
  nextCursor?: string,
  body = "Choose an available date, or send Cancel to return to the main menu.",
): ConversationMessage {
  const rows: { id: string; title: string; description?: string }[] = days.map(({ date, available }) => ({
    id: `D:${date}`,
    title: shortDate(date),
    description: `${available} available time${available === 1 ? "" : "s"}`,
  }));
  if (nextCursor) rows.push({ id: `D:MORE:${nextCursor}`, title: "More dates" });
  return {
    type: "list",
    body,
    button: "View dates",
    section: "Available dates",
    rows,
  };
}

export function timesMessage(
  date: string,
  timezone: string,
  available: { startsAt: string; label: string }[],
  page: number,
  body = `Choose a time on ${shortDate(date)} (${timezone}), or send Cancel to return to the main menu.`,
): ConversationMessage {
  const start = page * 8;
  const rows = available.slice(start, start + 8).map((slot) => ({ id: `S:${slot.startsAt}`, title: slot.label }));
  if (page > 0) rows.unshift({ id: "S:PREVIOUS", title: "Previous times" });
  if (start + 8 < available.length) rows.push({ id: "S:MORE", title: "More times" });
  return {
    type: "list",
    body,
    button: "View times",
    section: "Available times",
    rows,
  };
}

export function confirmCancellationMessage(
  startsAt: string,
  timezone: string,
  confirmationId: string,
  late = false,
): ConversationMessage {
  const lateNote = late
    ? "\n\nNote: Because this is within 2 hours of your appointment, it will be recorded as a late cancellation."
    : "";
  return {
    type: "buttons",
    body: `Cancel your appointment on ${shortTime(startsAt, timezone)} (${timezone})?${lateNote}`,
    buttons: [
      { id: "keep_appointment", title: "Keep appointment" },
      { id: `C:CONFIRM:${confirmationId}`, title: "Confirm cancellation" },
    ],
  };
}

export function cancellationListMessage(
  choices: { id: string; startsAt: Date; timezone: string }[],
  pageSize: number,
): ConversationMessage {
  const rows = choices.slice(0, pageSize).map((choice) => ({
    id: `C:SELECT:${choice.id}`,
    title: shortTime(choice.startsAt.toISOString(), choice.timezone),
    description: choice.timezone,
  }));
  if (choices.length > pageSize) rows.push({ id: "C:MORE", title: "More appointments", description: "" });
  return {
    type: "list",
    body: "Choose the appointment you want to cancel. Send Menu to go back.",
    button: "View appointments",
    section: "Upcoming appointments",
    rows,
  };
}

export function noUpcomingCancellationsMessage(): ConversationMessage {
  return {
    type: "buttons",
    body: "You don’t have any upcoming appointments to cancel.",
    buttons: [
      { id: "book", title: "Book appointment" },
      { id: "menu", title: "Back to menu" },
    ],
  };
}

export function cancelledMessage(
  options?: { late?: boolean; cooldown?: boolean; contact?: string },
): ConversationMessage {
  const parts = ["Your appointment has been cancelled."];
  if (options?.late) {
    parts.push("Because it was within 2 hours of the appointment time, it has been recorded as a late cancellation.");
  }
  if (options?.cooldown) {
    parts.push("After two cancellations, please wait 3 hours before booking again, or contact the clinic for help.");
    if (options.contact) parts.push(options.contact);
  }
  return {
    type: "buttons",
    body: parts.join("\n\n"),
    buttons: [
      { id: "book", title: "Book appointment" },
      { id: "menu", title: "Back to menu" },
    ],
  };
}

export function numberReplacementMessage(): ConversationMessage {
  return {
    type: "buttons",
    body: "Your email is verified. Replace the WhatsApp number linked to this account, or keep it and book just this visit from this number?",
    buttons: [
      { id: "replace_number", title: "Replace number" },
      { id: "keep_number", title: "Keep linked number" },
    ],
  };
}

export function bookingSummaryMessage(
  name: string,
  startsAt: string,
  timezone: string,
  visitType?: { name: string; durationMinutes?: number },
): ConversationMessage {
  const visitLine = visitType
    ? `\nVisit type: ${visitType.name}${visitType.durationMinutes ? ` (${visitType.durationMinutes} min)` : ""}`
    : "";
  return {
    type: "buttons",
    body: `Appointment summary\nName: ${name}${visitLine}\nDate and time: ${shortTime(startsAt, timezone)} (${timezone})\n\nChoose whether to receive WhatsApp appointment updates.`,
    buttons: [
      { id: "confirm_updates", title: "Confirm + updates" },
      { id: "confirm_no_updates", title: "Confirm only" },
      { id: "cancel_booking", title: "Cancel" },
    ],
  };
}
