import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const clinicSettings = pgTable("clinic_settings", {
  id: integer("id").primaryKey().default(1),
  name: text("name").notNull(),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  timezone: text("timezone").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [check("clinic_settings_singleton", sql`${table.id} = 1`)]);

export const doctorProfile = pgTable("doctor_profile", {
  id: integer("id").primaryKey().default(1).references(() => clinicSettings.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  durationMinutes: integer("duration_minutes").notNull().default(20),
  bufferBeforeMinutes: integer("buffer_before_minutes").notNull().default(0),
  bufferAfterMinutes: integer("buffer_after_minutes").notNull().default(0),
  minLeadMinutes: integer("min_lead_minutes").notNull().default(60),
  bookingHorizonDays: integer("booking_horizon_days").notNull().default(30),
}, (table) => [
  check("doctor_profile_singleton", sql`${table.id} = 1`),
  check("doctor_duration_range", sql`${table.durationMinutes} between 5 and 240`),
  check("doctor_buffer_before_range", sql`${table.bufferBeforeMinutes} between 0 and 120`),
  check("doctor_buffer_after_range", sql`${table.bufferAfterMinutes} between 0 and 120`),
  check("doctor_lead_range", sql`${table.minLeadMinutes} between 0 and 10080`),
  check("doctor_horizon_range", sql`${table.bookingHorizonDays} between 1 and 365`),
]);

export const weeklyHours = pgTable("weekly_hours", {
  doctorId: integer("doctor_id").notNull().references(() => doctorProfile.id, { onDelete: "cascade" }),
  // Monday = 0 through Sunday = 6; values are local wall-clock minutes, not UTC instants.
  day: integer("day").notNull(),
  startMinute: integer("start_minute").notNull(),
  endMinute: integer("end_minute").notNull(),
}, (table) => [
  primaryKey({ columns: [table.doctorId, table.day, table.startMinute] }),
  check("weekly_hours_day", sql`${table.day} between 0 and 6`),
  check("weekly_hours_interval", sql`${table.startMinute} >= 0 and ${table.endMinute} <= 1439 and ${table.startMinute} < ${table.endMinute}`),
]);

export const visitTypes = pgTable("visit_types", {
  id: uuid("id").primaryKey().defaultRandom(),
  doctorId: integer("doctor_id").notNull().references(() => doctorProfile.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  feeLabel: text("fee_label").notNull().default(""),
  durationMinutes: integer("duration_minutes").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("visit_type_single_doctor", sql`${table.doctorId} = 1`),
  check("visit_type_name_length", sql`char_length(${table.name}) between 1 and 80`),
  check("visit_type_description_length", sql`char_length(${table.description}) <= 200`),
  check("visit_type_fee_label_length", sql`char_length(${table.feeLabel}) <= 40`),
  check("visit_type_duration_range", sql`${table.durationMinutes} between 5 and 240`),
  check("visit_type_sort_order", sql`${table.sortOrder} >= 0`),
  check("visit_type_default_active", sql`not ${table.isDefault} or ${table.isActive}`),
  uniqueIndex("visit_type_single_default").on(table.doctorId).where(sql`${table.isDefault} = true`),
  index("visit_type_doctor_sort").on(table.doctorId, table.sortOrder, table.createdAt),
]);
