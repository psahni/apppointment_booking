import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgSchema, pgTable, text, timestamp, uniqueIndex, uuid, type PgSchema } from "drizzle-orm/pg-core";

export const patientAuthSchema = pgSchema("patient_auth");
export const staffAuthSchema = pgSchema("staff_auth");

// Separate identities and credentials: a patient OTP never authenticates a staff user.
function authTables(schema: PgSchema) {
  const user = schema.table("user", {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  });
  const session = schema.table("session", {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  });
  const account = schema.table("account", {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  });
  const verification = schema.table("verification", verificationColumns());
  return { user, session, account, verification };
}

function verificationColumns() {
  return {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  };
}

export const patientAuthTables = authTables(patientAuthSchema);
export const staffAuthTables = authTables(staffAuthSchema);
// Explicit table exports let Drizzle Kit discover all migration entities.
export const patientUser = patientAuthTables.user;
export const patientSession = patientAuthTables.session;
export const patientAccount = patientAuthTables.account;
export const patientVerification = patientAuthTables.verification;
export const mapleDemoVerification = patientAuthSchema.table("maple_demo_verification", verificationColumns());
export const staffUser = staffAuthTables.user;
export const staffSession = staffAuthTables.session;
export const staffAccount = staffAuthTables.account;
export const staffVerification = staffAuthTables.verification;

export const staffAccess = pgTable("staff_access", {
  userId: text("user_id").primaryKey().references(() => staffUser.id, { onDelete: "cascade" }),
  role: text("role").$type<"admin" | "staff">().notNull(),
  active: boolean("active").notNull().default(true),
  adminPinHash: text("admin_pin_hash"),
  failedPinAttempts: integer("failed_pin_attempts").notNull().default(0),
  pinLockedUntil: timestamp("pin_locked_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("staff_access_role", sql`${table.role} in ('admin', 'staff')`),
  check("staff_access_pin_owner", sql`(${table.role} = 'admin' and ${table.adminPinHash} is not null) or (${table.role} = 'staff' and ${table.adminPinHash} is null)`),
  check("staff_access_pin_attempts", sql`${table.failedPinAttempts} >= 0`),
  uniqueIndex("staff_access_one_admin").on(table.role).where(sql`${table.role} = 'admin'`),
]);

// Verified WhatsApp phone identity bound to a patient account (no plaintext phone stored).
export const patientWhatsappIdentities = pgTable("patient_whatsapp_identities", {
  patientUserId: text("patient_user_id").primaryKey().references(() => patientUser.id, { onDelete: "cascade" }),
  senderHash: text("sender_hash").notNull().unique(),
  phoneCiphertext: text("phone_ciphertext").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
});

// Single-use inbound "Sign in with WhatsApp" challenge bridging browser poll and signed Meta webhook.
export const whatsappLoginChallenges = pgTable("whatsapp_login_challenges", {
  id: uuid("id").primaryKey().defaultRandom(),
  codeHash: text("code_hash").notNull().unique(),
  browserTokenHash: text("browser_token_hash").notNull().unique(),
  status: text("status").$type<"pending" | "verified" | "consumed">().notNull().default("pending"),
  patientUserId: text("patient_user_id").references(() => patientUser.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("whatsapp_login_challenges_expires_at_idx").on(table.expiresAt),
  check("whatsapp_login_challenge_status", sql`${table.status} in ('pending', 'verified', 'consumed')`),
  check("whatsapp_login_challenge_state_consistency", sql`(${table.status} = 'pending' and ${table.patientUserId} is null and ${table.verifiedAt} is null and ${table.consumedAt} is null) or (${table.status} = 'verified' and ${table.patientUserId} is not null and ${table.verifiedAt} is not null and ${table.consumedAt} is null) or (${table.status} = 'consumed' and ${table.patientUserId} is not null and ${table.verifiedAt} is not null and ${table.consumedAt} is not null)`),
  check("whatsapp_login_challenge_expiry", sql`${table.expiresAt} > ${table.createdAt}`),
]);
