import "server-only";
import { and, eq, gt, isNotNull, or, sql } from "drizzle-orm";
import type { ApplicationDatabase } from "@/db/connection";
import { patientSession, patientUser, patientWhatsappIdentities } from "@/db/schema/auth";
import { whatsappPatientLinks } from "@/db/schema/notifications";
import { verifiedPatientEmailAddress } from "@/modules/identity/whatsapp-login";
import { BookingError, type WhatsAppBookingPrincipal } from "./models";

type Transaction = Parameters<Parameters<ApplicationDatabase["transaction"]>[0]>[0];

export type VerifiedPatientIdentity = {
  userId: string;
  email: string | null;
  whatsappSenderHash: string | null;
};

export async function verifiedPatientIdentity(tx: Transaction, principal: WhatsAppBookingPrincipal): Promise<VerifiedPatientIdentity | null> {
  if ("senderHash" in principal) {
    const [identity] = await tx
      .select({
        userId: patientUser.id,
        email: patientUser.email,
        emailVerified: patientUser.emailVerified,
        senderHash: patientWhatsappIdentities.senderHash,
      })
      .from(patientWhatsappIdentities)
      .innerJoin(patientUser, eq(patientUser.id, patientWhatsappIdentities.patientUserId))
      .where(and(
        eq(patientWhatsappIdentities.patientUserId, principal.userId),
        eq(patientWhatsappIdentities.senderHash, principal.senderHash),
      ))
      .for("share", { of: patientWhatsappIdentities });
    if (!identity) return null;
    return {
      userId: identity.userId,
      email: verifiedPatientEmailAddress(identity),
      whatsappSenderHash: identity.senderHash,
    };
  }
  if ("linkHash" in principal) {
    const [linked] = await tx.select({
      userId: patientUser.id,
      email: patientUser.email,
      emailVerified: patientUser.emailVerified,
    }).from(whatsappPatientLinks)
      .innerJoin(patientUser, eq(patientUser.id, whatsappPatientLinks.patientUserId))
      .where(and(eq(patientUser.id, principal.userId), eq(patientUser.email, principal.email),
        eq(patientUser.emailVerified, true), eq(whatsappPatientLinks.linkHash, principal.linkHash)))
      .for("share", { of: whatsappPatientLinks });
    if (!linked) return null;
    return { userId: linked.userId, email: verifiedPatientEmailAddress(linked), whatsappSenderHash: null };
  }
  const [current] = await tx.select({
    userId: patientUser.id,
    email: patientUser.email,
    emailVerified: patientUser.emailVerified,
    senderHash: patientWhatsappIdentities.senderHash,
  }).from(patientSession)
    .innerJoin(patientUser, eq(patientUser.id, patientSession.userId))
    .leftJoin(patientWhatsappIdentities, eq(patientWhatsappIdentities.patientUserId, patientUser.id))
    .where(and(
      eq(patientSession.id, principal.sessionId),
      eq(patientSession.userId, principal.userId),
      gt(patientSession.expiresAt, sql`clock_timestamp()`),
      or(eq(patientUser.emailVerified, true), isNotNull(patientWhatsappIdentities.patientUserId)),
    ));
  if (!current) return null;
  return {
    userId: current.userId,
    email: verifiedPatientEmailAddress(current),
    whatsappSenderHash: current.senderHash ?? null,
  };
}

export async function verifiedPatientEmail(tx: Transaction, principal: WhatsAppBookingPrincipal) {
  const verified = await verifiedPatientIdentity(tx, principal);
  return verified?.email ?? undefined;
}

type PatientAuth = {
  api: { getSession(input: { headers: Headers; query: { disableCookieCache: true; disableRefresh: true } }):
    Promise<{ session: { id: string; userId: string } } | null> };
};

export function createPatientBookingAccess(patientAuth: PatientAuth) {
  return async (headers: Headers) => {
    const authenticated = await patientAuth.api.getSession({ headers, query: { disableCookieCache: true, disableRefresh: true } });
    if (!authenticated) throw new BookingError(401, "SIGN_IN_REQUIRED", "Sign in to book an appointment.");
    return { userId: authenticated.session.userId, sessionId: authenticated.session.id };
  };
}
