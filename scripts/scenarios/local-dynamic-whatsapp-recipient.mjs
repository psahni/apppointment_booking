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

const validPhone = (args.phone || envFile.WHATSAPP_TEST_RECIPIENT || "").trim();
if (!/^\+[1-9]\d{6,14}$/.test(validPhone)) {
  throw new Error("Provide a valid E.164 authorized phone via --phone=+countrycode... or WHATSAPP_TEST_RECIPIENT in .env.local.");
}
if (envFile.WHATSAPP_ENABLED !== "true" || !envFile.WHATSAPP_PHONE_NUMBER_ID) {
  throw new Error("Set WHATSAPP_ENABLED=true and WHATSAPP_PHONE_NUMBER_ID in .env.local before running this scenario.");
}

const dates = args.date ? [args.date] : futureDates(2, 12);
const shouldSpawnDynamic = Boolean(args["spawn-dynamic"]) || (!args.url && Boolean(envFile.WHATSAPP_TEST_RECIPIENT?.trim()));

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
    } catch { /* Still booting. */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Temporary dynamic server at ${url} did not become ready in time.`);
}

async function startIsolatedDynamicServer() {
  const folder = await mkdtemp(join(tmpdir(), "nuvortiq-dynamic-wa-"));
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
  const childEnv = {
    ...process.env,
    ...envFile,
    NODE_ENV: "development",
    APP_URL: baseUrl,
    LOCAL_AUTH_EMAIL_PREVIEW: "true",
    WHATSAPP_ENABLED: "true",
    WHATSAPP_TEST_RECIPIENT: "",
    NEXT_TELEMETRY_DISABLED: "1",
  };
  const nextBin = resolve(root, "node_modules/.bin/next");
  const child = spawn(nextBin, ["dev", "--webpack", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: source,
    env: childEnv,
    stdio: "ignore",
    detached: true,
  });

  await waitForServer(baseUrl);
  return {
    baseUrl,
    logPath: join(source, ".local", "email-preview.log"),
    async stop() {
      if (child.pid && child.exitCode === null) {
        try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { /* ignore */ } }
        await new Promise((r) => setTimeout(r, 800));
      }
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    },
  };
}

function readLogLines(logPath) {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}

async function waitForLogEntry(logPath, afterCount, predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = readLogLines(logPath).slice(afterCount).find(predicate);
    if (match) return match;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

async function waitForNotification(client, appointmentId, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let row = null;
  while (Date.now() < deadline) {
    const { rows } = await client.query(`
      SELECT a.id, a.status AS appointment_status, c.consented,
             n.status AS whatsapp_status, n.attempts, n.provider_reference, n.error_code
      FROM appointments a
      LEFT JOIN whatsapp_consents c ON c.appointment_id = a.id
      LEFT JOIN notifications n ON n.appointment_id = a.id AND n.channel = 'whatsapp' AND n.event = 'booking_created'
      WHERE a.id = $1
    `, [appointmentId]);
    row = rows[0] ?? null;
    if (row && row.whatsapp_status && row.whatsapp_status !== "pending" && row.whatsapp_status !== "sending") {
      return row;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return row;
}

async function signInAndBook(browser, { baseUrl, logPath, email, name, phone, verifyLiveCopy }) {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    const beforeOtp = readLogLines(logPath).length;
    await page.goto(`${baseUrl}/login?next=/book`, { waitUntil: "networkidle" });
    await page.locator("input#patient-email").fill(email);
    await page.getByRole("button", { name: /send code|continue/i }).click();

    const otpEntry = await waitForLogEntry(
      logPath,
      beforeOtp,
      (e) => e.event === "auth_email_simulated" && e.kind === "patient" && e.to === email,
    );
    if (!otpEntry) throw new Error(`No simulated OTP found in ${logPath} for ${email}.`);
    const codeMatch = String(otpEntry.body || "").match(/\b(\d{4,6})\b/);
    if (!codeMatch) throw new Error("Could not extract OTP code from simulated email log.");

    const codeInput = page.locator("input#patient-code");
    await codeInput.waitFor({ state: "visible", timeout: 15_000 });
    await codeInput.fill(codeMatch[1]);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => u.pathname === "/book", { timeout: 20_000 });

    for (const date of dates) {
      await page.goto(`${baseUrl}/book?date=${date}`, { waitUntil: "networkidle" });
      const slotBtn = page.locator("button:not([disabled])[aria-disabled='false']").filter({ hasText: /\d{1,2}:\d{2}\s*(AM|PM)/i }).first();
      if (!(await slotBtn.isVisible().catch(() => false))) continue;

      const slotText = (await slotBtn.innerText()).trim();
      await slotBtn.click();

      const detailsDialog = page.getByRole("dialog", { name: "Your details", exact: true });
      await detailsDialog.waitFor({ state: "visible", timeout: 10_000 });
      await detailsDialog.getByLabel(/full name/i).fill(name);
      await detailsDialog.getByLabel(/phone number/i).fill(phone);
      await detailsDialog.locator("input[type='checkbox']").check();

      if (verifyLiveCopy) {
        const detailsText = await detailsDialog.innerText();
        if (!detailsText.includes("Include your country code") || detailsText.includes("registered test recipient")) {
          throw new Error(`Expected live dynamic WhatsApp consent copy in details dialog, got: ${detailsText}`);
        }
      }

      await detailsDialog.getByRole("button", { name: /review booking/i }).click();
      const reviewDialog = page.getByRole("dialog", { name: "Review your appointment", exact: true });
      await reviewDialog.waitFor({ state: "visible", timeout: 10_000 });

      if (verifyLiveCopy) {
        const reviewText = await reviewDialog.innerText();
        if (!reviewText.includes("WhatsApp notifications: Consent given") || reviewText.includes("test recipient only")) {
          throw new Error(`Expected live 'Consent given' wording in review dialog, got: ${reviewText}`);
        }
      }

      const [bookingRes] = await Promise.all([
        page.waitForResponse((res) => res.url().endsWith("/api/patient/bookings") && res.request().method() === "POST"),
        reviewDialog.getByRole("button", { name: /confirm booking/i }).click(),
      ]);
      if (bookingRes.status() !== 200) continue;
      const body = await bookingRes.json();
      await page.getByText(/appointment confirmed/i).waitFor({ state: "visible", timeout: 12_000 });
      return { appointmentId: body.receipt.id, date, slotText };
    }
    throw new Error(`Could not find an available slot across dates: ${dates.join(", ")}`);
  } finally {
    await context.close();
  }
}

let tempServer = null;
const client = new pg.Client({ connectionString: envFile.DATABASE_URL });
const browser = await chromium.launch({ headless: true });

try {
  const target = shouldSpawnDynamic
    ? (tempServer = await startIsolatedDynamicServer())
    : {
      baseUrl: (args.url || process.env.LOCAL_URL || "http://localhost:3000").replace(/\/$/, ""),
      logPath: join(root, ".local", "email-preview.log"),
    };

  console.log(`Running dynamic WhatsApp scenario against ${target.baseUrl} (${shouldSpawnDynamic ? "isolated server with WHATSAPP_TEST_RECIPIENT blank" : "existing server"}).`);
  await client.connect();

  const suffix = Date.now().toString().slice(-5);

  // Case 1: Valid E.164 phone entered dynamically on /book -> delivered via WHATSAPP_PHONE_NUMBER_ID.
  const validBooking = await signInAndBook(browser, {
    baseUrl: target.baseUrl,
    logPath: target.logPath,
    email: `dynamic-wa-ok+${suffix}@example.test`,
    name: "Dynamic WhatsApp Valid Test",
    phone: validPhone,
    verifyLiveCopy: true,
  });
  const validResult = await waitForNotification(client, validBooking.appointmentId);
  console.log("Case 1 (valid E.164 dynamic recipient):", {
    date: validBooking.date,
    slot: validBooking.slotText,
    appointmentStatus: validResult?.appointment_status,
    consented: validResult?.consented,
    whatsappStatus: validResult?.whatsapp_status,
    attempts: validResult?.attempts,
    hasProviderReference: Boolean(validResult?.provider_reference),
    errorCode: validResult?.error_code,
  });
  if (!validResult || validResult.appointment_status !== "confirmed" || validResult.consented !== true || validResult.whatsapp_status !== "accepted" || !validResult.provider_reference || validResult.error_code !== null) {
    throw new Error(`Case 1 failed: expected accepted dynamic WhatsApp send, got ${JSON.stringify(validResult)}`);
  }

  // Case 2: Non-E.164 phone (missing +countrycode) -> booking still confirmed, Meta skipped, INVALID_WHATSAPP_RECIPIENT recorded.
  const invalidBooking = await signInAndBook(browser, {
    baseUrl: target.baseUrl,
    logPath: target.logPath,
    email: `dynamic-wa-bad+${suffix}@example.test`,
    name: "Dynamic WhatsApp Non-E164 Test",
    phone: "9876543210",
    verifyLiveCopy: false,
  });
  const invalidResult = await waitForNotification(client, invalidBooking.appointmentId);
  console.log("Case 2 (non-E.164 phone without +countrycode):", {
    date: invalidBooking.date,
    slot: invalidBooking.slotText,
    appointmentStatus: invalidResult?.appointment_status,
    consented: invalidResult?.consented,
    whatsappStatus: invalidResult?.whatsapp_status,
    attempts: invalidResult?.attempts,
    hasProviderReference: Boolean(invalidResult?.provider_reference),
    errorCode: invalidResult?.error_code,
  });
  if (!invalidResult || invalidResult.appointment_status !== "confirmed" || invalidResult.consented !== true || invalidResult.whatsapp_status !== "failed" || invalidResult.error_code !== "INVALID_WHATSAPP_RECIPIENT" || invalidResult.provider_reference !== null) {
    throw new Error(`Case 2 failed: expected failed/INVALID_WHATSAPP_RECIPIENT with confirmed booking, got ${JSON.stringify(invalidResult)}`);
  }

  console.log("PASS: Live /book dynamic copy verified, valid E.164 dynamic WhatsApp accepted by Meta, and non-E.164 safely rejected without failing booking.");
} finally {
  await browser.close().catch(() => {});
  await client.end().catch(() => {});
  if (tempServer) await tempServer.stop();
}
