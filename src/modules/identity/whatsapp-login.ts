import "server-only";
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import { renderSVG } from "uqr";
import type { ApplicationDatabase } from "@/db/connection";
import { patientUser, patientWhatsappIdentities, whatsappLoginChallenges } from "@/db/schema/auth";
import { E164_PHONE_REGEX } from "@/modules/booking/models";

export const WHATSAPP_INTERNAL_EMAIL_DOMAIN = "@whatsapp.local";
export const WHATSAPP_LOGIN_COOKIE = "nuvortiq-wa-login";
export const WHATSAPP_LOGIN_TTL_MS = 5 * 60 * 1000;
const STALE_CHALLENGE_CLEANUP_MS = 60 * 60 * 1000;
const LOGIN_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars (unbiased bitmask)
const LOGIN_CODE_LENGTH = 8;

type Transaction = Parameters<Parameters<ApplicationDatabase["transaction"]>[0]>[0];

export function isInternalWhatsAppEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(WHATSAPP_INTERNAL_EMAIL_DOMAIN);
}

export function verifiedPatientEmailAddress(user: { email: string; emailVerified: boolean }): string | null {
  return user.emailVerified && !isInternalWhatsAppEmail(user.email) ? user.email : null;
}

export function internalWhatsAppEmail(senderHash: string): string {
  return `wa-${senderHash.slice(0, 32)}${WHATSAPP_INTERNAL_EMAIL_DOMAIN}`;
}

export function parseWhatsAppLoginCode(incoming: string): string | null {
  const match = incoming.trim().match(/^login\s+([a-z0-9]{6,12})$/i);
  return match ? match[1].toUpperCase() : null;
}

export function readWhatsAppPublicNumber(source: Record<string, string | undefined> = process.env): string | null {
  if (source.WHATSAPP_CONVERSATION_ENABLED !== "true") return null;
  if (source.PATIENT_DEMO_MODE === "true") return null;
  const candidate = source.WHATSAPP_PUBLIC_NUMBER?.trim();
  if (!candidate || !E164_PHONE_REGEX.test(candidate)) return null;
  return candidate;
}

export function whatsappWebLoginAvailable(source: Record<string, string | undefined> = process.env): boolean {
  return readWhatsAppPublicNumber(source) !== null;
}

export function buildWhatsAppLoginUrl(publicNumber: string, code: string): string {
  const digits = publicNumber.replace(/^\+/, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(`LOGIN ${code}`)}`;
}

export function buildWhatsAppBookingUrl(publicNumber: string): string {
  const digits = publicNumber.replace(/^\+/, "");
  return `https://wa.me/${digits}?text=book`;
}

export function readWhatsAppBookingUrl(source: Record<string, string | undefined> = process.env): string | null {
  const publicNumber = readWhatsAppPublicNumber(source);
  return publicNumber ? buildWhatsAppBookingUrl(publicNumber) : null;
}

function generateLoginCode(): string {
  const bytes = randomBytes(LOGIN_CODE_LENGTH);
  let code = "";
  for (let i = 0; i < LOGIN_CODE_LENGTH; i++) {
    code += LOGIN_CODE_ALPHABET[bytes[i] & 31];
  }
  return code;
}

export function createWhatsAppIdentityCrypto(encodedKey: string | undefined) {
  if (!encodedKey || !/^[A-Za-z0-9+/]{43}=$/.test(encodedKey) || Buffer.from(encodedKey, "base64").length !== 32) {
    throw new Error("Invalid server configuration: BOOKING_DATA_KEY must be 32 random bytes encoded as base64.");
  }
  const root = Buffer.from(encodedKey, "base64");
  // Match conversation-vault's sender index derivation so hashes align across modules.
  const indexKey = Buffer.from(hkdfSync("sha256", root, "nuvortiq-booking-v1", "whatsapp-sender-index", 32));
  const phoneKey = Buffer.from(hkdfSync("sha256", root, "nuvortiq-booking-v1", "whatsapp-identity-phone", 32));
  const challengeKey = Buffer.from(hkdfSync("sha256", root, "nuvortiq-booking-v1", "whatsapp-login-challenge", 32));
  return {
    senderHash(phone: string) {
      return createHmac("sha256", indexKey).update(phone).digest("hex");
    },
    codeHash(code: string) {
      return createHmac("sha256", challengeKey).update(`code:${code.trim().toUpperCase()}`).digest("hex");
    },
    browserTokenHash(token: string) {
      return createHmac("sha256", challengeKey).update(`browser:${token}`).digest("hex");
    },
    encryptPhone(patientUserId: string, phone: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", phoneKey, iv);
      cipher.setAAD(Buffer.from(`patient-whatsapp-identity:${patientUserId}:v1`));
      const ciphertext = Buffer.concat([cipher.update(phone, "utf8"), cipher.final()]);
      return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(".");
    },
    decryptPhone(patientUserId: string, envelope: string): string {
      try {
        const [version, iv, tag, ciphertext, extra] = envelope.split(".");
        if (version !== "v1" || extra !== undefined || !ciphertext || Buffer.from(iv, "base64").length !== 12 || Buffer.from(tag, "base64").length !== 16) {
          throw new Error();
        }
        const decipher = createDecipheriv("aes-256-gcm", phoneKey, Buffer.from(iv, "base64"));
        decipher.setAAD(Buffer.from(`patient-whatsapp-identity:${patientUserId}:v1`));
        decipher.setAuthTag(Buffer.from(tag, "base64"));
        return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
      } catch {
        throw new Error("Unable to read protected WhatsApp identity.");
      }
    },
  };
}

export type WhatsAppIdentityCrypto = ReturnType<typeof createWhatsAppIdentityCrypto>;

export async function resolveOrCreateWhatsAppPatient(
  tx: Transaction,
  crypto: WhatsAppIdentityCrypto,
  input: { phone: string; name?: string; now: Date; preferredUserId?: string },
): Promise<{ userId: string; senderHash: string; created: boolean }> {
  const senderHash = crypto.senderHash(input.phone);
  const cleanName = input.name?.trim();
  const [existing] = await tx
    .select({ patientUserId: patientWhatsappIdentities.patientUserId, userName: patientUser.name })
    .from(patientWhatsappIdentities)
    .innerJoin(patientUser, eq(patientUser.id, patientWhatsappIdentities.patientUserId))
    .where(eq(patientWhatsappIdentities.senderHash, senderHash))
    .limit(1);

  if (existing) {
    if (cleanName && existing.userName === "WhatsApp Patient") {
      await tx.update(patientUser)
        .set({ name: cleanName, updatedAt: input.now })
        .where(eq(patientUser.id, existing.patientUserId));
    }
    return { userId: existing.patientUserId, senderHash, created: false };
  }

  // Preserve continuity if an active legacy email-linked conversation already owns this sender.
  if (input.preferredUserId) {
    const [preferred] = await tx
      .select({ id: patientUser.id })
      .from(patientUser)
      .where(eq(patientUser.id, input.preferredUserId))
      .limit(1);
    if (preferred) {
      await tx.insert(patientWhatsappIdentities).values({
        patientUserId: preferred.id,
        senderHash,
        phoneCiphertext: crypto.encryptPhone(preferred.id, input.phone),
        verifiedAt: input.now,
      }).onConflictDoNothing();
      const [bound] = await tx
        .select({ patientUserId: patientWhatsappIdentities.patientUserId })
        .from(patientWhatsappIdentities)
        .where(eq(patientWhatsappIdentities.senderHash, senderHash))
        .limit(1);
      if (bound) return { userId: bound.patientUserId, senderHash, created: false };
    }
  }

  const email = internalWhatsAppEmail(senderHash);
  const candidateId = randomUUID();
  await tx.insert(patientUser).values({
    id: candidateId,
    name: cleanName || "WhatsApp Patient",
    email,
    emailVerified: false,
    createdAt: input.now,
    updatedAt: input.now,
  }).onConflictDoNothing();

  const [user] = await tx
    .select({ id: patientUser.id })
    .from(patientUser)
    .where(eq(patientUser.email, email))
    .limit(1);
  if (!user) throw new Error("Unable to resolve WhatsApp patient account.");

  await tx.insert(patientWhatsappIdentities).values({
    patientUserId: user.id,
    senderHash,
    phoneCiphertext: crypto.encryptPhone(user.id, input.phone),
    verifiedAt: input.now,
  }).onConflictDoNothing();

  const [identity] = await tx
    .select({ patientUserId: patientWhatsappIdentities.patientUserId })
    .from(patientWhatsappIdentities)
    .where(eq(patientWhatsappIdentities.senderHash, senderHash))
    .limit(1);
  if (!identity) throw new Error("Unable to persist WhatsApp patient identity.");

  return { userId: identity.patientUserId, senderHash, created: identity.patientUserId === candidateId };
}

export async function startWhatsAppLoginChallenge(
  db: ApplicationDatabase,
  crypto: WhatsAppIdentityCrypto,
  publicNumber: string,
  clock = () => new Date(),
) {
  const now = clock();
  const expiresAt = new Date(now.getTime() + WHATSAPP_LOGIN_TTL_MS);
  const code = generateLoginCode();
  const browserToken = randomBytes(32).toString("base64url");

  await db.transaction(async (tx) => {
    await tx.delete(whatsappLoginChallenges)
      .where(lt(whatsappLoginChallenges.expiresAt, new Date(now.getTime() - STALE_CHALLENGE_CLEANUP_MS)));
    await tx.insert(whatsappLoginChallenges).values({
      codeHash: crypto.codeHash(code),
      browserTokenHash: crypto.browserTokenHash(browserToken),
      status: "pending",
      expiresAt,
      createdAt: now,
    });
  });

  const whatsappUrl = buildWhatsAppLoginUrl(publicNumber, code);
  const qrSvg = renderSVG(whatsappUrl, { border: 2 });
  return { code, browserToken, whatsappUrl, qrSvg, expiresAt: expiresAt.toISOString() };
}

export async function verifyWhatsAppLoginChallenge(
  tx: Transaction,
  crypto: WhatsAppIdentityCrypto,
  input: { phone: string; code: string; now: Date },
): Promise<{ verified: false } | { verified: true; userId: string; senderHash: string }> {
  const [challenge] = await tx
    .select()
    .from(whatsappLoginChallenges)
    .where(eq(whatsappLoginChallenges.codeHash, crypto.codeHash(input.code)))
    .for("update");

  if (!challenge || challenge.status !== "pending" || challenge.expiresAt <= input.now) {
    return { verified: false };
  }

  const patient = await resolveOrCreateWhatsAppPatient(tx, crypto, { phone: input.phone, now: input.now });
  await tx.update(whatsappLoginChallenges)
    .set({ status: "verified", patientUserId: patient.userId, verifiedAt: input.now })
    .where(and(eq(whatsappLoginChallenges.id, challenge.id), eq(whatsappLoginChallenges.status, "pending")));

  return { verified: true, userId: patient.userId, senderHash: patient.senderHash };
}

export async function consumeWhatsAppLoginChallenge(
  db: ApplicationDatabase,
  crypto: WhatsAppIdentityCrypto,
  browserToken: string,
  now: Date,
): Promise<
  | { status: "expired" }
  | { status: "pending" }
  | { status: "authenticated"; user: typeof patientUser.$inferSelect }
> {
  return db.transaction(async (tx) => {
    const [challenge] = await tx
      .select()
      .from(whatsappLoginChallenges)
      .where(eq(whatsappLoginChallenges.browserTokenHash, crypto.browserTokenHash(browserToken)))
      .for("update");

    if (!challenge || challenge.status === "consumed" || challenge.expiresAt <= now) {
      return { status: "expired" as const };
    }
    if (challenge.status === "pending" || !challenge.patientUserId) {
      return { status: "pending" as const };
    }

    const [user] = await tx
      .select()
      .from(patientUser)
      .where(eq(patientUser.id, challenge.patientUserId))
      .limit(1);
    if (!user) return { status: "expired" as const };

    await tx.update(whatsappLoginChallenges)
      .set({ status: "consumed", consumedAt: now })
      .where(and(eq(whatsappLoginChallenges.id, challenge.id), eq(whatsappLoginChallenges.status, "verified")));

    return { status: "authenticated" as const, user };
  });
}
