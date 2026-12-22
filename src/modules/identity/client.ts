"use client";

type StaffAction = "sign-in/admin-pin" | "email-otp/send-verification-otp" | "sign-in/email-otp" | "sign-out";
type PatientAction = Exclude<StaffAction, "sign-in/admin-pin">;

export type WhatsAppLoginChallenge = {
  code: string;
  whatsappUrl: string;
  qrSvg: string;
  expiresAt: string;
};

export type WhatsAppLoginPollResult = {
  status: "pending" | "expired" | "authenticated";
};

async function requestAuthJson<T = unknown>(boundary: "patient" | "staff", action: string, body: object): Promise<T> {
  const response = await fetch(`/api/auth/${boundary}/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    credentials: "same-origin", cache: "no-store", body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(result?.error ?? "Sign-in is temporarily unavailable. Please try again.");
  }
  return result as T;
}

export async function requestStaffAuth(action: StaffAction, body: object) {
  await requestAuthJson("staff", action, body);
}
export async function requestPatientAuth(action: PatientAction, body: object) {
  await requestAuthJson("patient", action, body);
}
export function startPatientWhatsAppLogin() {
  return requestAuthJson<WhatsAppLoginChallenge>("patient", "whatsapp/start", {});
}
export function pollPatientWhatsAppLogin() {
  return requestAuthJson<WhatsAppLoginPollResult>("patient", "whatsapp/poll", {});
}
