import { randomBytes } from "node:crypto";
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

const recipientPhone = (args.phone || envFile.WHATSAPP_TEST_RECIPIENT || "").trim();
if (!/^\+[1-9]\d{6,14}$/.test(recipientPhone)) {
  throw new Error("Provide a valid E.164 authorized phone via --phone=+countrycode... or WHATSAPP_TEST_RECIPIENT in .env.local.");
}
if (envFile.WHATSAPP_ENABLED !== "true" || !envFile.WHATSAPP_PHONE_NUMBER_ID || !envFile.WHATSAPP_ACCESS_TOKEN) {
  throw new Error("Set WHATSAPP_ENABLED=true, WHATSAPP_PHONE_NUMBER_ID, and WHATSAPP_ACCESS_TOKEN in .env.local before running this scenario.");
}

const reminderTemplateName = (args.template || envFile.WHATSAPP_REMINDER_TEMPLATE_NAME || "appointment_reminder").trim();
const templateLanguage = (args["template-language"] || envFile.WHATSAPP_TEMPLATE_LANGUAGE || "en_US").trim();
const reminderLanguage = (args["reminder-language"] || envFile.WHATSAPP_REMINDER_TEMPLATE_LANGUAGE || "").trim();
const cronSecret = `scenario-cron-${randomBytes(16).toString("hex")}`;
// Pick dates at least 3 days out so both 24h and 2h reminders are well beyond the 15-minute grace window.
const dates = args.date ? [args.date] : futureDates(3, 14);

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
  throw new Error(`Temporary reminder test server at ${url} did not become ready in time.`);
}

async function startIsolatedReminderServer() {
  const folder = await mkdtemp(join(tmpdir(), "nuvortiq-reminders-"));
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
    WHATSAPP_TEMPLATE_LANGUAGE: templateLanguage,
    WHATSAPP_REMINDER_TEMPLATE_NAME: reminderTemplateName,
    ...(reminderLanguage ? { WHATSAPP_REMINDER_TEMPLATE_LANGUAGE: reminderLanguage } : {}),
    CRON_SECRET: cronSecret,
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

async function waitForConfirmationSettled(client, appointmentId, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await client.query(`
      SELECT channel, event, status, attempts, provider_reference, error_code
      FROM notifications
      WHERE appointment_id = $1 AND event = 'booking_created'
    `, [appointmentId]);
    if (rows.length >= 2 && rows.every((r) => r.status !== "pending" && r.status !== "sending")) {
      return rows;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const { rows } = await client.query(`
    SELECT channel, event, status, attempts, provider_reference, error_code
    FROM notifications
    WHERE appointment_id = $1 AND event = 'booking_created'
  `, [appointmentId]);
  return rows;
}

async function fetchReminders(client, appointmentId) {
  const { rows } = await client.query(`
    SELECT channel, event, status, attempts, scheduled_send_at, sent_at, provider_reference, error_code
    FROM notifications
    WHERE appointment_id = $1 AND event IN ('reminder_24h', 'reminder_2h')
    ORDER BY event ASC, channel ASC
  `, [appointmentId]);
  return rows;
}

async function signInPatient(page, { baseUrl, logPath, email }) {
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
}

async function bookSlotWithWhatsApp(page, { baseUrl, name, phone, skipDates = new Set() }) {
  for (const date of dates) {
    if (skipDates.has(date)) continue;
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
    await detailsDialog.getByRole("button", { name: /review booking/i }).click();

    const reviewDialog = page.getByRole("dialog", { name: "Review your appointment", exact: true });
    await reviewDialog.waitFor({ state: "visible", timeout: 10_000 });

    const [bookingRes] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith("/api/patient/bookings") && res.request().method() === "POST"),
      reviewDialog.getByRole("button", { name: /confirm booking/i }).click(),
    ]);
    if (bookingRes.status() !== 200) continue;
    const body = await bookingRes.json();
    await page.getByText(/appointment confirmed/i).waitFor({ state: "visible", timeout: 12_000 });
    return { appointmentId: body.receipt.id, startsAt: new Date(body.receipt.startsAt), date, slotText };
  }
  throw new Error(`Could not find an available future slot across dates: ${dates.join(", ")}`);
}

async function callCron(baseUrl, authHeader) {
  const headers = authHeader ? { authorization: authHeader } : {};
  const res = await fetch(`${baseUrl}/api/cron/notifications`, { method: "POST", headers });
  const body = await res.json().catch(() => null);
  return { status: res.status, cacheControl: res.headers.get("cache-control"), body };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

let tempServer = null;
const client = new pg.Client({ connectionString: envFile.DATABASE_URL });
const browser = await chromium.launch({ headless: true });

try {
  tempServer = await startIsolatedReminderServer();
  const { baseUrl, logPath } = tempServer;
  console.log(`Isolated reminder server ready at ${baseUrl} (template=${reminderTemplateName}, language=${templateLanguage}).`);

  await client.connect();
  const suffix = Date.now().toString().slice(-5);

  // --- Step 1: Cron auth guard (unauthorized calls must be rejected) ---
  const noAuth = await callCron(baseUrl, null);
  assert(noAuth.status === 401, `Expected 401 without Authorization header, got ${noAuth.status}`);
  const badAuth = await callCron(baseUrl, "Bearer wrong-secret");
  assert(badAuth.status === 401, `Expected 401 with wrong Bearer token, got ${badAuth.status}`);
  console.log("Verified /api/cron/notifications rejects missing and invalid Bearer tokens (401).");

  // --- Case 1: Book >48h future slot -> verify atomic 24h & 2h queuing -> live Meta dispatch ---
  const case1Email = `reminder-live+${suffix}@example.test`;
  const context1 = await browser.newContext();
  const page1 = await context1.newPage();
  let booking1;
  try {
    await signInPatient(page1, { baseUrl, logPath, email: case1Email });
    booking1 = await bookSlotWithWhatsApp(page1, {
      baseUrl,
      name: "Reminder Live Test",
      phone: recipientPhone,
    });
  } finally {
    await context1.close();
  }

  const confirmations1 = await waitForConfirmationSettled(client, booking1.appointmentId);
  console.log("Case 1 booking committed:", {
    date: booking1.date,
    slot: booking1.slotText,
    confirmations: confirmations1.map((r) => ({ channel: r.channel, status: r.status, errorCode: r.error_code })),
  });

  const initialReminders = await fetchReminders(client, booking1.appointmentId);
  assert(initialReminders.length === 4, `Expected 4 reminder rows (24h & 2h x email & whatsapp), got ${initialReminders.length}`);
  const expected24h = booking1.startsAt.getTime() - 24 * 60 * 60 * 1000;
  const expected2h = booking1.startsAt.getTime() - 2 * 60 * 60 * 1000;
  for (const row of initialReminders) {
    assert(row.status === "pending", `Expected initial reminder ${row.channel}:${row.event} to be pending, got ${row.status}`);
    const expectedTs = row.event === "reminder_24h" ? expected24h : expected2h;
    assert(
      Math.abs(new Date(row.scheduled_send_at).getTime() - expectedTs) < 1_000,
      `Scheduled time mismatch for ${row.channel}:${row.event}`,
    );
  }
  console.log("Verified all 4 reminders (24h & 2h, email & whatsapp) atomically queued with exact UTC timestamps.");

  // Early sweep must NOT send future reminders.
  const earlySweep = await callCron(baseUrl, `Bearer ${cronSecret}`);
  assert(earlySweep.status === 200 && earlySweep.body?.ok === true, `Early sweep failed: ${JSON.stringify(earlySweep)}`);
  assert(earlySweep.cacheControl === "private, no-store", `Expected private, no-store header, got ${earlySweep.cacheControl}`);
  assert(
    earlySweep.body.processed.email === 0 && earlySweep.body.processed.whatsapp === 0,
    `Expected 0 processed before reminders are due, got ${JSON.stringify(earlySweep.body.processed)}`,
  );
  console.log("Verified future reminders are NOT sent early (processed={email:0, whatsapp:0}).");

  // --- Trigger 24h reminders with TWO concurrent cron sweeps to verify SKIP LOCKED single-send ---
  const before24hLogs = readLogLines(logPath).length;
  await client.query(`
    UPDATE notifications
    SET scheduled_send_at = NOW() - INTERVAL '1 minute'
    WHERE appointment_id = $1 AND event = 'reminder_24h' AND status = 'pending'
  `, [booking1.appointmentId]);

  const [sweep24A, sweep24B] = await Promise.all([
    callCron(baseUrl, `Bearer ${cronSecret}`),
    callCron(baseUrl, `Bearer ${cronSecret}`),
  ]);
  assert(sweep24A.status === 200 && sweep24B.status === 200, `Concurrent 24h sweeps failed: ${sweep24A.status}, ${sweep24B.status}`);
  const total24Email = sweep24A.body.processed.email + sweep24B.body.processed.email;
  const total24Wa = sweep24A.body.processed.whatsapp + sweep24B.body.processed.whatsapp;
  assert(total24Email === 1 && total24Wa === 1, `Expected concurrent sweeps to process exactly 1 email & 1 whatsapp 24h reminder, got email=${total24Email}, whatsapp=${total24Wa}`);

  const after24hRows = await fetchReminders(client, booking1.appointmentId);
  const wa24 = after24hRows.find((r) => r.channel === "whatsapp" && r.event === "reminder_24h");
  const email24 = after24hRows.find((r) => r.channel === "email" && r.event === "reminder_24h");
  const stillPending2h = after24hRows.filter((r) => r.event === "reminder_2h");

  console.log("24h reminder dispatch result:", {
    concurrentSweeps: [sweep24A.body.processed, sweep24B.body.processed],
    whatsapp24h: { status: wa24?.status, attempts: wa24?.attempts, hasProviderRef: Boolean(wa24?.provider_reference), errorCode: wa24?.error_code },
    email24h: { status: email24?.status, attempts: email24?.attempts, errorCode: email24?.error_code },
  });
  assert(
    wa24?.status === "accepted" && wa24.attempts === 1 && Boolean(wa24.provider_reference) && wa24.error_code === null,
    `24h WhatsApp reminder was NOT accepted by Meta: ${JSON.stringify(wa24)}`,
  );
  assert(stillPending2h.every((r) => r.status === "pending"), "2h reminders should still be pending after 24h sweep.");

  const email24Log = await waitForLogEntry(
    logPath,
    before24hLogs,
    (e) => e.event === "appointment_email_simulated" && e.to === case1Email && String(e.subject || "").includes("in 24 hours"),
    5_000,
  );
  assert(Boolean(email24Log), "Expected simulated 24h reminder email in .local/email-preview.log.");
  console.log("Verified 24h WhatsApp reminder ACCEPTED by Meta (once across concurrent sweeps) + 24h email logged.");

  // --- Trigger 2h reminders ---
  const before2hLogs = readLogLines(logPath).length;
  await client.query(`
    UPDATE notifications
    SET scheduled_send_at = NOW() - INTERVAL '1 minute'
    WHERE appointment_id = $1 AND event = 'reminder_2h' AND status = 'pending'
  `, [booking1.appointmentId]);

  const sweep2h = await callCron(baseUrl, `Bearer ${cronSecret}`);
  assert(
    sweep2h.status === 200 && sweep2h.body.processed.email === 1 && sweep2h.body.processed.whatsapp === 1,
    `Expected 2h sweep to process 1 email & 1 whatsapp, got ${JSON.stringify(sweep2h)}`,
  );

  const after2hRows = await fetchReminders(client, booking1.appointmentId);
  const wa2 = after2hRows.find((r) => r.channel === "whatsapp" && r.event === "reminder_2h");
  console.log("2h reminder dispatch result:", {
    whatsapp2h: { status: wa2?.status, attempts: wa2?.attempts, hasProviderRef: Boolean(wa2?.provider_reference), errorCode: wa2?.error_code },
  });
  assert(
    wa2?.status === "accepted" && wa2.attempts === 1 && Boolean(wa2.provider_reference) && wa2.error_code === null,
    `2h WhatsApp reminder was NOT accepted by Meta: ${JSON.stringify(wa2)}`,
  );

  const email2Log = await waitForLogEntry(
    logPath,
    before2hLogs,
    (e) => e.event === "appointment_email_simulated" && e.to === case1Email && String(e.subject || "").includes("in 2 hours"),
    5_000,
  );
  assert(Boolean(email2Log), "Expected simulated 2h reminder email in .local/email-preview.log.");

  // Follow-up idempotency sweep must send 0 duplicates.
  const repeatSweep = await callCron(baseUrl, `Bearer ${cronSecret}`);
  assert(
    repeatSweep.status === 200 && repeatSweep.body.processed.email === 0 && repeatSweep.body.processed.whatsapp === 0,
    `Expected 0 duplicate sends on repeat sweep, got ${JSON.stringify(repeatSweep.body)}`,
  );
  console.log("Verified 2h WhatsApp reminder ACCEPTED by Meta + 2h email logged + repeat sweep sent 0 duplicates.");

  // --- Case 2: Consent withdrawal + patient self-cancellation suppress all pending reminders ---
  const case2Email = `reminder-cancel+${suffix}@example.test`;
  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  let booking2;
  try {
    await signInPatient(page2, { baseUrl, logPath, email: case2Email });
    booking2 = await bookSlotWithWhatsApp(page2, {
      baseUrl,
      name: "Reminder Suppression Test",
      phone: recipientPhone,
    });
    await waitForConfirmationSettled(client, booking2.appointmentId);

    const beforeWithdraw = await fetchReminders(client, booking2.appointmentId);
    assert(beforeWithdraw.length === 4 && beforeWithdraw.every((r) => r.status === "pending"), "Case 2 should start with 4 pending reminders.");

    await page2.goto(`${baseUrl}/appointments`, { waitUntil: "networkidle" });
    const upcomingList = page2.getByRole("list", { name: "Upcoming appointments" });
    await upcomingList.waitFor({ state: "visible", timeout: 15_000 });

    // Withdraw WhatsApp consent first -> only WhatsApp reminders suppressed; email reminders stay pending.
    const [withdrawRes] = await Promise.all([
      page2.waitForResponse((res) => res.url().endsWith("/api/patient/whatsapp/withdraw") && res.request().method() === "POST"),
      upcomingList.getByRole("button", { name: "Withdraw WhatsApp consent" }).first().click(),
    ]);
    assert(withdrawRes.status() === 200, `Expected 200 from WhatsApp consent withdrawal, got ${withdrawRes.status()}`);
    await upcomingList.getByRole("button", { name: "Withdraw WhatsApp consent" }).first().waitFor({ state: "detached", timeout: 10_000 });

    const afterWithdraw = await fetchReminders(client, booking2.appointmentId);
    const waAfterWithdraw = afterWithdraw.filter((r) => r.channel === "whatsapp");
    const emailAfterWithdraw = afterWithdraw.filter((r) => r.channel === "email");
    assert(
      waAfterWithdraw.every((r) => r.status === "suppressed" && r.error_code === "CONSENT_WITHDRAWN"),
      `Expected WhatsApp reminders suppressed with CONSENT_WITHDRAWN, got ${JSON.stringify(waAfterWithdraw)}`,
    );
    assert(
      emailAfterWithdraw.every((r) => r.status === "pending"),
      `Expected email reminders to remain pending after WhatsApp withdrawal, got ${JSON.stringify(emailAfterWithdraw)}`,
    );

    // Self-cancel the appointment -> remaining email reminders immediately suppressed.
    await upcomingList.getByRole("button", { name: "Cancel appointment" }).first().click();
    const dialog = page2.locator("dialog[open]");
    await dialog.waitFor({ state: "visible", timeout: 10_000 });
    const [cancelRes] = await Promise.all([
      page2.waitForResponse((res) => res.url().endsWith("/api/patient/appointments/cancel") && res.request().method() === "POST"),
      dialog.getByRole("button", { name: "Cancel appointment" }).click(),
    ]);
    assert(cancelRes.status() === 200, `Expected 200 from patient self-cancellation, got ${cancelRes.status()}`);
    await page2.getByText(/cancelled/i).first().waitFor({ state: "visible", timeout: 15_000 });
  } finally {
    await context2.close();
  }

  const afterCancel = await fetchReminders(client, booking2.appointmentId);
  assert(
    afterCancel.every((r) => r.status === "suppressed"),
    `Expected all Case 2 reminders suppressed after cancel, got ${JSON.stringify(afterCancel)}`,
  );
  const afterCancelSweep = await callCron(baseUrl, `Bearer ${cronSecret}`);
  assert(
    afterCancelSweep.status === 200 && afterCancelSweep.body.processed.email === 0 && afterCancelSweep.body.processed.whatsapp === 0,
    `Expected 0 stale reminders sent after cancel, got ${JSON.stringify(afterCancelSweep.body)}`,
  );
  console.log("Verified Case 2: WhatsApp withdrawal suppressed WhatsApp reminders only, self-cancel suppressed remaining email reminders, and cron sent 0 stale notices.");

  console.log("PASS: Automated 24h & 2h reminders (live Meta appointment_reminder + simulated email + cron auth + SKIP LOCKED concurrency + lifecycle suppression) all verified.");
} finally {
  await browser.close().catch(() => {});
  await client.end().catch(() => {});
  if (tempServer) await tempServer.stop();
}
