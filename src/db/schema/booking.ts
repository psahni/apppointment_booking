import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { patientUser, staffUser } from "./auth";
import { doctorProfile, visitTypes } from "./clinic";
import { reservations } from "./scheduling";
import type { BookingReceipt } from "@/modules/booking/models";

export const appointments = pgTable("appointments", {
  id: uuid("id").primaryKey().defaultRandom(),
  doctorId: integer("doctor_id").notNull().references(() => doctorProfile.id),
  // Cancellation detaches/releases occupancy while retaining appointment history.
  reservationId: uuid("reservation_id").unique().references(() => reservations.id),
  visitTypeId: uuid("visit_type_id").references(() => visitTypes.id, { onDelete: "set null" }),
  visitTypeName: text("visit_type_name"),
  patientUserId: text("patient_user_id").references(() => patientUser.id),
  createdByStaffId: text("created_by_staff_id").references(() => staffUser.id),
  source: text("source").$type<"patient" | "clinic">().notNull(),
  status: text("status").$type<"confirmed" | "cancelled" | "completed" | "no_show">().notNull().default("confirmed"),
  contactCiphertext: text("contact_ciphertext").notNull(),
  whatsappNumberVerified: boolean("whatsapp_number_verified").notNull().default(false),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  timezone: text("timezone").notNull(),
  durationMinutes: integer("duration_minutes").notNull(),
  bufferBeforeMinutes: integer("buffer_before_minutes").notNull(),
  bufferAfterMinutes: integer("buffer_after_minutes").notNull(),
  patientCancelledAt: timestamp("patient_cancelled_at", { withTimezone: true }),
  patientCancellationLate: boolean("patient_cancellation_late"),
  cancelledByStaffId: text("cancelled_by_staff_id").references(() => staffUser.id),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancellationReason: text("cancellation_reason"),
  rebookingInstruction: text("rebooking_instruction"),
  originalTimeBlocked: boolean("original_time_blocked").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("appointment_single_doctor", sql`${table.doctorId} = 1`),
  check("appointment_source", sql`(${table.source} = 'patient' and ${table.patientUserId} is not null and ${table.createdByStaffId} is null) or (${table.source} = 'clinic' and ${table.patientUserId} is null and ${table.createdByStaffId} is not null)`),
  check("appointment_status", sql`${table.status} in ('confirmed', 'cancelled', 'completed', 'no_show')`),
  check("confirmed_appointment_reservation", sql`${table.status} <> 'confirmed' or ${table.reservationId} is not null`),
  check("appointment_duration", sql`${table.durationMinutes} between 5 and 240 and ${table.endsAt} = ${table.startsAt} + ${table.durationMinutes} * interval '1 minute'`),
  check("appointment_buffers", sql`${table.bufferBeforeMinutes} between 0 and 120 and ${table.bufferAfterMinutes} between 0 and 120`),
  check("appointment_doctor_cancellation", sql`(${table.cancelledByStaffId} is null and ${table.cancelledAt} is null and ${table.cancellationReason} is null and ${table.rebookingInstruction} is null and ${table.originalTimeBlocked} = false) or (${table.cancelledByStaffId} is not null and ${table.status} = 'cancelled' and ${table.cancelledAt} is not null and ${table.cancellationReason} is not null and char_length(${table.cancellationReason}) between 1 and 160 and ${table.rebookingInstruction} is not null and char_length(${table.rebookingInstruction}) <= 300)`),
  check("appointment_patient_cancellation", sql`(${table.patientCancelledAt} is null and ${table.patientCancellationLate} is null) or (${table.patientCancelledAt} is not null and ${table.patientCancellationLate} is not null and ${table.status} = 'cancelled' and ${table.patientUserId} is not null and ${table.cancelledByStaffId} is null and ${table.patientCancelledAt} < ${table.startsAt} and ${table.patientCancellationLate} = (${table.startsAt} - ${table.patientCancelledAt} < interval '2 hours'))`),
  index("appointment_doctor_start").on(table.doctorId, table.startsAt),
  index("appointment_patient_start").on(table.patientUserId, table.startsAt),
]);

export const bookingAudit = pgTable("booking_audit", {
  id: uuid("id").primaryKey().defaultRandom(),
  appointmentId: uuid("appointment_id").notNull().references(() => appointments.id),
  action: text("action").notNull().default("created"),
  actorKind: text("actor_kind").$type<"patient" | "staff">().notNull(),
  actorId: text("actor_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("booking_audit_creation").on(table.appointmentId, table.action).where(sql`${table.action} <> 'rescheduled'`),
  check("booking_audit_action", sql`${table.action} in ('created', 'cancelled', 'completed', 'no_show', 'rescheduled')`),
  check("booking_audit_actor", sql`${table.actorKind} in ('patient', 'staff')`),
]);

export const bookingRequests = pgTable("booking_requests", {
  actorKind: text("actor_kind").$type<"patient" | "staff">().notNull(),
  actorId: text("actor_id").notNull(),
  requestId: uuid("request_id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  appointmentId: uuid("appointment_id").notNull().references(() => appointments.id),
  // Original confirmation survives later appointment changes; never include contacts here.
  receipt: jsonb("receipt").$type<BookingReceipt>().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.actorKind, table.actorId, table.requestId] }),
  check("booking_request_actor", sql`${table.actorKind} in ('patient', 'staff')`),
  check("booking_request_expiry", sql`${table.expiresAt} > ${table.createdAt}`),
]);
