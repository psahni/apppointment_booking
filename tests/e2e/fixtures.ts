import { test as base } from "@playwright/test";
import { Client } from "pg";
export { expect } from "@playwright/test";

const TEST_NETS = ["192.0.2", "198.51.100", "203.0.113"] as const;
let nextClientIndex = 0;

export const test = base.extend<{ resetClinic: void }>({
  // Each browser case owns its settings/overrides and auth state; never fall back to a developer database URL.
  resetClinic: [async ({}, provide) => {
    const connectionString = process.env.NUVORTIQ_E2E_DATABASE_URL;
    if (!connectionString || new URL(connectionString).pathname !== "/nuvortiq_browser") throw new Error("Isolated browser database was not configured.");
    const client = new Client({ connectionString });
    try {
      await client.connect();
      await client.query("DELETE FROM booking_requests");
      await client.query("DELETE FROM booking_audit");
      await client.query("DELETE FROM appointments");
      await client.query("DELETE FROM clinic_settings WHERE id = 1");
      await client.query("DELETE FROM whatsapp_conversations");
      await client.query("DELETE FROM whatsapp_webhook_messages");
      await client.query("DELETE FROM whatsapp_login_challenges");
      await client.query("DELETE FROM patient_whatsapp_identities");
      await client.query("DELETE FROM whatsapp_patient_links");
      await client.query("DELETE FROM whatsapp_reply_events");
      await client.query("DELETE FROM patient_auth.session");
      await client.query("DELETE FROM patient_auth.verification");
      await client.query("DELETE FROM patient_auth.maple_demo_verification");
      await client.query('DELETE FROM patient_auth."user" WHERE email NOT IN (\'patient@example.test\', \'other@example.test\', \'doctor@example.test\')');
      await client.query("DELETE FROM staff_auth.session");
      await client.query("DELETE FROM staff_auth.verification");
      await client.query('DELETE FROM staff_auth."user" WHERE email NOT IN (\'doctor@example.test\', \'staff@example.test\')');
      await client.query("UPDATE staff_access SET active = true, failed_pin_attempts = 0, pin_locked_until = NULL");
    }
    finally { await client.end(); }
    await provide();
  }, { auto: true }],
  baseURL: async ({}, provide) => { await provide(process.env.NUVORTIQ_E2E_URL); },
  // Assign a unique RFC 5737 test IP per case so real per-IP rate limits never collide across tests.
  extraHTTPHeaders: async ({}, provide) => {
    const index = nextClientIndex++;
    const subnet = TEST_NETS[Math.floor(index / 240) % TEST_NETS.length];
    const host = (index % 240) + 1;
    await provide({ "x-forwarded-for": `${subnet}.${host}` });
  },
});
