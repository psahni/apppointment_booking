import "server-only";
import type { AuthMailer, LoginCode } from "./mail";
import { createResendEmailSender, escapeEmailHtml } from "@/modules/notifications/email-provider";

function loginMessage(message: LoginCode, audience: string) {
  const code = escapeEmailHtml(message.code);
  return { to: message.email, subject: `${audience} sign-in code`,
    text: `Your ${audience.toLowerCase()} sign-in code is ${message.code}. It expires in 5 minutes. If you did not request this code, you can ignore this email.`,
    html: `<p>Your ${audience.toLowerCase()} sign-in code is <strong>${code}</strong>.</p><p>It expires in 5 minutes. If you did not request this code, you can ignore this email.</p>` };
}

export function createResendAuthMailer(source: Record<string, string | undefined> = process.env, request: typeof fetch = fetch): AuthMailer {
  const sender = createResendEmailSender(source, request);
  async function send(message: ReturnType<typeof loginMessage>) {
    const result = await sender.send(message);
    if (result.status !== "accepted") throw new Error("Email delivery failed. Please request a new code and try again.");
  }
  return {
    async sendPatientLoginCode(message) { await send(loginMessage(message, "Patient")); },
    async sendStaffLoginCode(message) { await send(loginMessage(message, "Clinic staff")); },
  };
}
