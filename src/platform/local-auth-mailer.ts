import "server-only";
import { chmod, mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import type { EmailSender } from "@/modules/notifications/email-provider";
import type { AuthMailer, LoginCode } from "./mail";

async function appendPreviewLog(directory: string, entry: Record<string, unknown>) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "email-preview.log");
  const file = await open(path, "a", 0o600);
  try {
    await chmod(path, 0o600);
    await file.write(`${JSON.stringify({ ...entry, createdAt: new Date().toISOString() })}\n`);
  } finally { await file.close(); }
}

/** Local-only simulated email. The one-time code is intentionally visible in this ignored file. */
export function createLocalAuthMailer(directory = join(process.cwd(), ".local")): AuthMailer {
  async function write(kind: "patient" | "staff", { email, code }: LoginCode) {
    const body = `Your ${kind} sign-in code is ${code}. It expires in five minutes and can be used once.`;
    await appendPreviewLog(directory, { event: "auth_email_simulated", delivery: "simulated email — not sent", kind, to: email, subject: "Your sign-in code", body });
  }
  return {
    sendPatientLoginCode: (message) => write("patient", message),
    sendStaffLoginCode: (message) => write("staff", message),
  };
}

/** Local-only simulated appointment email sender for LOCAL_AUTH_EMAIL_PREVIEW=true. */
export function createLocalPreviewEmailSender(directory = join(process.cwd(), ".local")): EmailSender {
  return {
    async send(message) {
      await appendPreviewLog(directory, {
        event: "appointment_email_simulated",
        delivery: "simulated email — not sent",
        to: message.to,
        subject: message.subject,
        body: message.text,
        idempotencyKey: message.idempotencyKey ?? null,
      });
      return { status: "suppressed", errorCode: "LOCAL_EMAIL_PREVIEW" };
    },
  };
}
