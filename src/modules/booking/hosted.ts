import "server-only";
import { eq } from "drizzle-orm";
import { APIError } from "better-auth/api";
import type { ApplicationDatabase } from "@/db/connection";
import { patientUser, patientWhatsappIdentities } from "@/db/schema/auth";
import type { PatientPrincipal } from "@/modules/identity/patient-access";
import { createWhatsAppIdentityCrypto, verifiedPatientEmailAddress } from "@/modules/identity/whatsapp-login";
import { createSlotAvailabilityService } from "@/modules/scheduling/slots";

export function createHostedBookingService(
  db: ApplicationDatabase,
  access: { requirePatientAccess(headers: Headers): Promise<PatientPrincipal> },
  clock = () => new Date(),
  bookingDataKey?: string,
) {
  const slots = createSlotAvailabilityService(db, clock);
  async function view(headers: Headers, date?: string, visitTypeId?: string) {
    const principal = await access.requirePatientAccess(headers);
    const [patient] = await db
      .select({
        email: patientUser.email,
        emailVerified: patientUser.emailVerified,
        phoneCiphertext: patientWhatsappIdentities.phoneCiphertext,
      })
      .from(patientUser)
      .leftJoin(patientWhatsappIdentities, eq(patientWhatsappIdentities.patientUserId, patientUser.id))
      .where(eq(patientUser.id, principal.userId));
    if (!patient || (!patient.emailVerified && !patient.phoneCiphertext)) {
      throw new APIError("UNAUTHORIZED", { message: "Sign in to book an appointment." });
    }
    let phone: string | null = null;
    if (patient.phoneCiphertext) {
      try {
        phone = createWhatsAppIdentityCrypto(bookingDataKey ?? process.env.BOOKING_DATA_KEY).decryptPhone(principal.userId, patient.phoneCiphertext);
      } catch {
        phone = null;
      }
    }
    return {
      email: verifiedPatientEmailAddress(patient),
      phone,
      availability: await slots.read(date, visitTypeId ? { visitTypeId } : undefined),
    };
  }
  return { view };
}
