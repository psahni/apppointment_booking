import { sql } from "drizzle-orm";
import { boolean, check, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { patientUser } from "./auth";
import { appointments } from "./booking";

export const whatsappConsents = pgTable("whatsapp_consents", {
  appointmentId: uuid("appointment_id").primaryKey().references(() => appointments.id, { onDelete: "cascade" }),
  consented: boolean("consented").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  withdrawn: boolean("withdrawn").notNull().default(false),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
}, (t) => [check("whatsapp_consent_withdrawal", sql`(${t.withdrawn} = false and ${t.withdrawnAt} is null) or (${t.consented} = true and ${t.withdrawn} = true and ${t.withdrawnAt} >= ${t.recordedAt})`)]);

export type NotificationStatus = "pending" | "sending" | "accepted" | "failed" | "uncertain" | "suppressed";
export type NotificationChannel = "email" | "whatsapp";
export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  channel: text("channel").$type<NotificationChannel>().notNull(),
  appointmentId: uuid("appointment_id").notNull().references(() => appointments.id, { onDelete: "cascade" }),
  event: text("event").$type<"booking_created" | "appointment_cancelled">().notNull().default("booking_created"),
  status: text("status").$type<NotificationStatus>().notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  sameDaySlots: text("same_day_slots").array(),
  providerReference: text("provider_reference"),
  errorCode: text("error_code"),
}, (t) => [unique("notification_appointment_event_channel").on(t.appointmentId, t.event, t.channel),
  check("notification_channel", sql`${t.channel} in ('email', 'whatsapp')`),
  check("notification_event", sql`${t.event} in ('booking_created', 'appointment_cancelled')`),
  check("notification_status", sql`${t.status} in ('pending', 'sending', 'accepted', 'failed', 'uncertain', 'suppressed')`),
  check("notification_attempt_count", sql`${t.attempts} between 0 and 1000`)]);

// Temporary source-compatible names keep channel consumers explicit while sharing one table.
export const whatsappNotifications = notifications;
export const emailNotifications = notifications;

// Local-only preview jobs. No patient contacts or real delivery status are stored here.
export const localBookingEmails = pgTable("local_booking_emails", {
  appointmentId: uuid("appointment_id").primaryKey().references(() => appointments.id, { onDelete: "cascade" }),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  loggedAt: timestamp("logged_at", { withTimezone: true }),
});

// Sender identifiers are keyed hashes; conversation contents are encrypted by the service.
export const whatsappConversations = pgTable("whatsapp_conversations", {
  senderHash: text("sender_hash").primaryKey(),
  state: text("state").notNull(),
  payloadCiphertext: text("payload_ciphertext").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check("whatsapp_conversation_state", sql`${t.state} in ('MAIN_MENU', 'WAITING_FOR_NAME', 'WAITING_FOR_EMAIL', 'WAITING_FOR_CODE', 'CONFIRMING_NUMBER_REPLACEMENT', 'SELECTING_DATE', 'SELECTING_SLOT', 'CONFIRMING_BOOKING', 'BOOKING_COMPLETED', 'SUPPORT_REQUESTED', 'SELECTING_CANCELLATION', 'CONFIRMING_CANCELLATION')`)]);

export const whatsappWebhookMessages = pgTable("whatsapp_webhook_messages", {
  messageId: text("message_id").primaryKey(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
});

// The digest binds the signed sender number to the email verified for this account.
export const whatsappPatientLinks = pgTable("whatsapp_patient_links", {
  patientUserId: text("patient_user_id").primaryKey().references(() => patientUser.id, { onDelete: "cascade" }),
  linkHash: text("link_hash").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
});
