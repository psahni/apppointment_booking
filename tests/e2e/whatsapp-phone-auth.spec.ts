import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { test, expect } from "./fixtures";

async function withDatabase<T>(work: (client: Client) => Promise<T>) {
  const connectionString = process.env.NUVORTIQ_E2E_DATABASE_URL;
  if (!connectionString || new URL(connectionString).pathname !== "/nuvortiq_browser") {
    throw new Error("Expected isolated browser database.");
  }
  const client = new Client({ connectionString });
  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.end();
  }
}

test("hides Sign in with WhatsApp on /login when WHATSAPP_PUBLIC_NUMBER is not configured and rejects @whatsapp.local email OTP", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Send code", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with WhatsApp", exact: true })).toHaveCount(0);

  const response = await page.request.post("/api/auth/patient/email-otp/send-verification-otp", {
    headers: { origin: new URL(page.url()).origin },
    data: { email: "wa-1234567890abcdef1234567890abcdef@whatsapp.local", type: "sign-in" },
  });
  expect(response.status()).toBe(403);

  const startResponse = await page.request.post("/api/auth/patient/whatsapp/start", {
    headers: { origin: new URL(page.url()).origin },
    data: {},
  });
  expect(startResponse.status()).toBe(503);
});

test("phone-only WhatsApp patient books on /book without email and renders cleanly on /appointments and /admin/appointments", async ({ page, browser }) => {
  const targetDay = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

  // Seed clinic settings + hours in isolated browser DB.
  await withDatabase(async (client) => {
    await client.query("INSERT INTO clinic_settings (id, name, timezone) VALUES (1, 'WhatsApp Phone Clinic', 'UTC')");
    await client.query("INSERT INTO doctor_profile (id, name, duration_minutes, min_lead_minutes) VALUES (1, 'Dr. Demo', 20, 0)");
    for (let weekday = 0; weekday < 7; weekday++) {
      await client.query("INSERT INTO weekly_hours (doctor_id, day, start_minute, end_minute) VALUES (1, $1, 540, 720)", [weekday]);
    }
    await client.query(`
      INSERT INTO visit_types (doctor_id, name, description, fee_label, duration_minutes, sort_order, is_active, is_default)
      VALUES (1, 'Consultation', '', '', 20, 0, true, true)
    `);
  });

  // Sign in a fresh synthetic patient, then convert that patient account to a phone-only WhatsApp identity
  // (email_verified = false + @whatsapp.local + patient_whatsapp_identities row) while keeping their session cookie.
  const tempEmail = `wa-e2e-${randomUUID().slice(0, 8)}@example.test`;
  await page.goto(`/login?next=${encodeURIComponent("/book")}`);
  await page.getByLabel("Email", { exact: true }).fill(tempEmail);
  await page.getByLabel("Email", { exact: true }).press("Enter");
  await expect(page.getByLabel("Code", { exact: true })).toBeFocused();
  await page.getByLabel("Code", { exact: true }).fill("0000");
  await page.getByLabel("Code", { exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Book an appointment", exact: true })).toBeVisible();

  await withDatabase(async (client) => {
    const { rows } = await client.query<{ id: string }>('SELECT id FROM patient_auth."user" WHERE email = $1', [tempEmail]);
    const userId = rows[0].id;
    await client.query(
      'UPDATE patient_auth."user" SET email = $1, email_verified = false WHERE id = $2',
      [`wa-${randomUUID().replace(/-/g, "")}@whatsapp.local`, userId],
    );
    await client.query(
      "INSERT INTO patient_whatsapp_identities (patient_user_id, sender_hash, phone_ciphertext, verified_at) VALUES ($1, $2, $3, now())",
      [userId, `hash-${randomUUID()}`, "v1.placeholder"],
    );
  });

  // Reload /book as a phone-only WhatsApp patient -> no Verified email input, can book with Name + Phone only.
  await page.goto(`/book?date=${targetDay}`);
  await page.getByRole("button", { name: "9:00 AM – 9:20 AM", exact: true }).click();
  const detailsDialog = page.getByRole("dialog", { name: "Your details", exact: true });
  await expect(detailsDialog).toContainText("Signed in with WhatsApp. No email is required for this booking.");
  await expect(detailsDialog.getByLabel("Verified email", { exact: true })).toHaveCount(0);

  await detailsDialog.getByLabel("Full name", { exact: true }).fill("Meera WhatsApp");
  await detailsDialog.getByLabel("Phone number", { exact: true }).fill("+91 98765 43210");
  await detailsDialog.getByRole("button", { name: "Review booking", exact: true }).click();

  const reviewDialog = page.getByRole("dialog", { name: "Review your appointment", exact: true });
  await expect(reviewDialog).not.toContainText("Verified email");
  await expect(reviewDialog).toContainText("Meera WhatsApp");
  await reviewDialog.getByRole("button", { name: "Confirm booking", exact: true }).click();

  const confirmation = page.getByRole("region", { name: "Booking confirmation", exact: true });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("link", { name: "View My appointments", exact: true }).click();
  await expect(page).toHaveURL(/\/appointments$/);
  await expect(page.getByRole("list", { name: "Upcoming appointments", exact: true })).toContainText("9:00 AM");

  // Admin views the phone-only appointment cleanly on /admin/appointments without email.
  const adminContext = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "203.0.113.235" } });
  const adminPage = await adminContext.newPage();
  try {
    await adminPage.goto("/admin");
    await adminPage.getByLabel("Email", { exact: true }).fill("doctor@example.test");
    await adminPage.getByLabel("PIN", { exact: true }).fill("0000");
    await adminPage.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(adminPage.getByRole("heading", { name: "Clinic workspace", exact: true })).toBeVisible();

    await adminPage.goto(`/admin/appointments?date=${targetDay}`);
    const list = adminPage.getByRole("list", { name: "Clinic appointments", exact: true });
    await expect(list).toContainText("Meera WhatsApp");
    await expect(list).toContainText("No email on file (WhatsApp booking)");
    await expect(list).toContainText("+919876543210");
  } finally {
    await adminContext.close();
  }
});
