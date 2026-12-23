import { createHmac, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import dotenv from "dotenv";
import pg from "pg";
import { chromium } from "@playwright/test";
import { futureDates, parseArgs } from "./_preview-helpers.mjs";

const args = parseArgs();
const root = process.cwd();
const envFile = dotenv.parse(readFileSync(join(root, ".env.local"), "utf8"));

const adminEmail = (args["admin-email"] || envFile.BOOTSTRAP_ADMIN_EMAIL || "").trim();
const adminPin = (args["admin-pin"] || envFile.BOOTSTRAP_ADMIN_PIN || "").trim();
if (!envFile.DATABASE_URL) throw new Error("DATABASE_URL is required in .env.local.");
if (!adminEmail || !adminPin) {
  throw new Error("Provide admin credentials via BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PIN in .env.local or --admin-email / --admin-pin.");
}

const appSecret = "local-scenario-whatsapp-secret-32chars";
const publicNumber = "+919800001234";
const syntheticPhoneDigits = `9198${String(Date.now()).slice(-8)}`;
const syntheticPhone = `+${syntheticPhoneDigits}`;
const dates = args.date ? [args.date] : futureDates(2, 14);

async function unusedPort() {
  const server = createServer();
  await new Promise((res, rej) => { server.once("error", rej); server.listen(0, "127.0.0.1", res); });
  const addr = server.address();
  await new Promise((res, rej) => server.close((err) => (err ? rej(err) : res())));
  return addr.port;
}

async function waitForServer(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/login`, { redirect: "manual" });
      if (res.status < 500) return;
    } catch { /* booting */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Temporary WhatsApp auth test server at ${url} did not become ready in time.`);
}

async function startIsolatedServer() {
  const folder = await mkdtemp(join(tmpdir(), "nuvortiq-wa-phone-auth-"));
  const source = join(folder, "app");
  for (const name of ["src", "next.config.ts", "postcss.config.mjs", "tsconfig.json", "package.json", "next-env.d.ts"]) {
    await cp(join(root, name), join(source, name), { recursive: true });
  }
  if (existsSync(join(root, "public"))) {
    await cp(join(root, "public"), join(source, "public"), { recursive: true });
  }
  await symlink(resolve(root, "node_modules"), join(source, "node_modules"), "dir");

  const port = await unusedPort();
  const baseUrl = `http://localhost:${port}`;
  const child = spawn(resolve(root, "node_modules/.bin/next"), ["dev", "--webpack", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: source,
    env: {
      ...process.env,
      ...envFile,
      NODE_ENV: "development",
      APP_URL: baseUrl,
      LOCAL_AUTH_EMAIL_PREVIEW: "true",
      EMAIL_DELIEVERY_ON: "true",
      WHATSAPP_ENABLED: "false",
      WHATSAPP_CONVERSATION_ENABLED: "true",
      WHATSAPP_PUBLIC_NUMBER: publicNumber,
      WHATSAPP_APP_SECRET: appSecret,
      WHATSAPP_VERIFY_TOKEN: "local-scenario-verify-token-1234",
      WHATSAPP_API_VERSION: "v25.0",
      WHATSAPP_PHONE_NUMBER_ID: "123456789012345",
      WHATSAPP_ACCESS_TOKEN: "local-synthetic-non-live-token",
      PATIENT_DEMO_MODE: "false",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: "ignore",
    detached: true,
  });

  await waitForServer(baseUrl);
  return {
    baseUrl,
    async stop() {
      if (child.pid && child.exitCode === null) {
        try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { /* ignore */ } }
        await new Promise((r) => setTimeout(r, 800));
      }
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    },
  };
}

async function postSignedWebhook(baseUrl, text, interactiveId) {
  const payload = {
    entry: [{
      changes: [{
        value: {
          messages: [{
            id: `wamid.scenario.${randomUUID()}`,
            from: syntheticPhoneDigits,
            type: interactiveId ? "interactive" : "text",
            ...(interactiveId
              ? { interactive: { button_reply: { id: interactiveId } } }
              : { text: { body: text } }),
          }],
        },
      }],
    }],
  };
  const raw = JSON.stringify(payload);
  const sig = `sha256=${createHmac("sha256", appSecret).update(raw).digest("hex")}`;
  // The transaction commits before outbound Meta send (which fails harmlessly with our synthetic non-live token).
  const res = await fetch(`${baseUrl}/api/webhooks/whatsapp`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": sig },
    body: raw,
  });
  if (res.status !== 200 && res.status !== 503) {
    throw new Error(`Unexpected webhook HTTP status ${res.status}: ${await res.text()}`);
  }
}

async function main() {
  const db = new pg.Client({ connectionString: envFile.DATABASE_URL });
  await db.connect();

  const server = await startIsolatedServer();
  const browser = await chromium.launch({ headless: true });
  let createdPatientUserId = null;

  try {
    // 1. Trigger phone-first WhatsApp registration via signed webhook (book -> Name) without any email OTP.
    await postSignedWebhook(server.baseUrl, null, "book");
    await postSignedWebhook(server.baseUrl, "WhatsApp Scenario Patient");

    const identityRes = await db.query(
      `SELECT pwi.patient_user_id, u.email, u.email_verified
       FROM patient_whatsapp_identities pwi
       JOIN patient_auth."user" u ON u.id = pwi.patient_user_id
       WHERE u.name = $1
       ORDER BY pwi.verified_at DESC LIMIT 1`,
      ["WhatsApp Scenario Patient"],
    );
    if (!identityRes.rows.length) throw new Error("Expected phone-first WhatsApp patient identity to be created after Name.");
    createdPatientUserId = identityRes.rows[0].patient_user_id;
    if (identityRes.rows[0].email_verified !== false || !identityRes.rows[0].email.endsWith("@whatsapp.local")) {
      throw new Error(`Expected internal phone-only placeholder email, got ${JSON.stringify(identityRes.rows[0])}`);
    }

    // 2. Open /login in headless Chromium and complete inbound "Sign in with WhatsApp".
    const patientContext = await browser.newContext();
    const page = await patientContext.newPage();
    await page.goto(`${server.baseUrl}/login?next=/book`, { waitUntil: "networkidle" });

    const waButton = page.getByRole("button", { name: "Sign in with WhatsApp", exact: true });
    await waButton.waitFor({ state: "visible", timeout: 10_000 });
    await waButton.click();

    const openWaLink = page.getByRole("link", { name: /Open WhatsApp/i });
    await openWaLink.waitFor({ state: "visible", timeout: 10_000 });
    const href = await openWaLink.getAttribute("href");
    const match = href?.match(/wa\.me\/919800001234\?text=LOGIN%20([A-Z0-9]{8})/);
    if (!match) throw new Error(`Unexpected WhatsApp login link: ${href}`);
    const loginCode = match[1];

    const qrCount = await page.locator('[aria-label="WhatsApp sign-in QR code"] svg').count();
    if (qrCount !== 1) throw new Error(`Expected desktop QR SVG on /login, found ${qrCount}`);

    // Send signed LOGIN <CODE> webhook -> waiting browser tab automatically detects verification and redirects to /book!
    await postSignedWebhook(server.baseUrl, `LOGIN ${loginCode}`);
    await page.waitForURL((u) => u.pathname === "/book", { timeout: 15_000 });

    // 3. Book on /book as phone-only WhatsApp patient (no Verified email field, pre-filled verified phone).
    let bookedDate = null;
    await page.waitForLoadState("networkidle");
    const initialOpen = page.locator("div[role='group'][aria-label='Appointment times'] button[aria-disabled='false']").first();
    if (await initialOpen.isVisible().catch(() => false)) {
      bookedDate = await page.locator("input#booking-date").inputValue();
      await initialOpen.click();
    } else {
      for (const candidate of futureDates(1, 21)) {
        await page.goto(`${server.baseUrl}/book?date=${candidate}`, { waitUntil: "networkidle" });
        const available = page.locator("div[role='group'][aria-label='Appointment times'] button[aria-disabled='false']").first();
        if (await available.isVisible().catch(() => false)) {
          bookedDate = candidate;
          await available.click();
          break;
        }
      }
    }
    if (!bookedDate) throw new Error("No available slots found on candidate dates.");

    const detailsDialog = page.getByRole("dialog", { name: "Your details", exact: true });
    await detailsDialog.waitFor({ state: "visible" });
    if (await detailsDialog.getByLabel("Verified email", { exact: true }).count() !== 0) {
      throw new Error("Expected Verified email field to be hidden for phone-only WhatsApp patient.");
    }
    const prefilledPhone = await detailsDialog.getByLabel("Phone number", { exact: true }).inputValue();
    if (prefilledPhone !== syntheticPhone) {
      throw new Error(`Expected pre-filled verified phone ${syntheticPhone}, got ${prefilledPhone}`);
    }

    await detailsDialog.getByLabel("Full name", { exact: true }).fill("WhatsApp Scenario Patient");
    await detailsDialog.getByRole("button", { name: "Review booking", exact: true }).click();
    const reviewDialog = page.getByRole("dialog", { name: "Review your appointment", exact: true });
    await reviewDialog.waitFor({ state: "visible" });
    await reviewDialog.getByRole("button", { name: "Confirm booking", exact: true }).click();
    await page.getByRole("region", { name: "Booking confirmation", exact: true }).waitFor({ state: "visible", timeout: 15_000 });

    const bookedRes = await db.query(
      "SELECT id, whatsapp_number_verified FROM appointments WHERE patient_user_id = $1",
      [createdPatientUserId],
    );
    if (bookedRes.rows.length !== 1 || !bookedRes.rows[0].whatsapp_number_verified) {
      throw new Error(`Expected 1 verified WhatsApp appointment, got ${JSON.stringify(bookedRes.rows)}`);
    }
    const appointmentId = bookedRes.rows[0].id;
    const emailJobs = await db.query(
      "SELECT id FROM notifications WHERE appointment_id = $1 AND channel = 'email'",
      [appointmentId],
    );
    if (emailJobs.rows.length !== 0) {
      throw new Error(`Expected zero email notifications for phone-only booking, found ${emailJobs.rows.length}`);
    }

    // 4. Verify /admin/appointments renders cleanly without @whatsapp.local placeholder.
    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    await adminPage.goto(`${server.baseUrl}/admin`, { waitUntil: "networkidle" });
    await adminPage.getByLabel("Email", { exact: true }).fill(adminEmail);
    await adminPage.getByLabel("PIN", { exact: true }).fill(adminPin);
    await adminPage.getByRole("button", { name: "Sign in", exact: true }).click();
    await adminPage.waitForURL(/\/admin\/workspace/, { timeout: 15_000 });
    await adminPage.goto(`${server.baseUrl}/admin/appointments?date=${bookedDate}`, { waitUntil: "networkidle" });

    const agendaText = await adminPage.getByRole("list", { name: "Clinic appointments", exact: true }).textContent();
    if (!agendaText?.includes("WhatsApp Scenario Patient") || !agendaText.includes("No email on file (WhatsApp booking)") || agendaText.includes("@whatsapp.local")) {
      throw new Error(`Unexpected admin agenda rendering: ${agendaText}`);
    }

    console.log(JSON.stringify({
      scenario: "local-whatsapp-phone-auth",
      status: "PASS",
      bookedDate,
      appointmentId,
      verifiedChecks: [
        "phone_first_whatsapp_registration_without_email_otp",
        "web_sign_in_with_whatsapp_qr_and_auto_poll_redirect",
        "email_less_web_booking_with_prefilled_verified_phone",
        "zero_email_notification_jobs_queued",
        "admin_agenda_clean_rendering_without_placeholder_leak",
      ],
    }, null, 2));
  } finally {
    if (createdPatientUserId) {
      const apptRows = await db.query("SELECT id, reservation_id FROM appointments WHERE patient_user_id = $1", [createdPatientUserId]);
      const apptIds = apptRows.rows.map((r) => r.id);
      const resIds = apptRows.rows.map((r) => r.reservation_id).filter(Boolean);
      if (apptIds.length) {
        await db.query("DELETE FROM booking_requests WHERE appointment_id = ANY($1::uuid[])", [apptIds]);
        await db.query("DELETE FROM booking_audit WHERE appointment_id = ANY($1::uuid[])", [apptIds]);
        await db.query("DELETE FROM appointments WHERE id = ANY($1::uuid[])", [apptIds]);
      }
      if (resIds.length) {
        await db.query("DELETE FROM reservations WHERE id = ANY($1::uuid[])", [resIds]);
      }
      await db.query("DELETE FROM whatsapp_reply_events WHERE patient_user_id = $1", [createdPatientUserId]);
      await db.query("DELETE FROM whatsapp_login_challenges WHERE patient_user_id = $1", [createdPatientUserId]);
      await db.query("DELETE FROM patient_whatsapp_identities WHERE patient_user_id = $1", [createdPatientUserId]);
      await db.query('DELETE FROM patient_auth."user" WHERE id = $1', [createdPatientUserId]);
    }
    await browser.close();
    await server.stop();
    await db.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
