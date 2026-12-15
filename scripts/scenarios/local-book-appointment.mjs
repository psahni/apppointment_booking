import { existsSync, readFileSync } from "node:fs";
import dotenv from "dotenv";
import pg from "pg";
import { chromium } from "@playwright/test";
import { futureDates, parseArgs } from "./_preview-helpers.mjs";

const args = parseArgs();
const baseUrl = (process.env.LOCAL_URL || "http://localhost:3000").replace(/\/$/, "");
const email = (args.email || `local-test+${Date.now().toString().slice(-4)}@example.test`).toLowerCase();
const dates = args.date ? [args.date] : futureDates(2, 10);
const logPath = ".local/email-preview.log";

function readLogLines() {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}

async function waitForLogEntry(afterCount, predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entries = readLogLines().slice(afterCount);
    const match = entries.find(predicate);
    if (match) return match;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

const initialLogCount = readLogLines().length;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();

let booked = null;
try {
  await page.goto(`${baseUrl}/login?next=/book`, { waitUntil: "networkidle" });
  await page.locator("input#patient-email").fill(email);
  await page.getByRole("button", { name: /send code|continue/i }).click();

  const otpEntry = await waitForLogEntry(
    initialLogCount,
    (e) => e.event === "auth_email_simulated" && e.kind === "patient" && e.to === email,
  );
  if (!otpEntry) throw new Error(`No simulated OTP entry found in ${logPath} for ${email}. Is LOCAL_AUTH_EMAIL_PREVIEW=true?`);
  const codeMatch = String(otpEntry.body || "").match(/\b(\d{4,6})\b/);
  if (!codeMatch) throw new Error("Could not extract OTP code from simulated email log.");
  console.log(`Read simulated OTP from ${logPath} for ${email}.`);

  const codeInput = page.locator("input#patient-code");
  await codeInput.waitFor({ state: "visible", timeout: 15_000 });
  await codeInput.fill(codeMatch[1]);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname === "/book", { timeout: 20_000 });

  const preBookLogCount = readLogLines().length;
  for (const date of dates) {
    await page.goto(`${baseUrl}/book?date=${date}`, { waitUntil: "networkidle" });
    const slotBtn = page.locator("button:not([disabled])").filter({ hasText: /\d{1,2}:\d{2}\s*(AM|PM)/i }).first();
    if (!(await slotBtn.isVisible().catch(() => false))) continue;

    const slotText = (await slotBtn.innerText()).trim();
    await slotBtn.click();
    await page.getByLabel(/name/i).first().fill("Local Automated Test");
    await page.getByLabel(/phone/i).first().fill("+447700900123");

    const reviewBtn = page.getByRole("button", { name: /review|continue/i }).first();
    if (await reviewBtn.isVisible().catch(() => false)) await reviewBtn.click();
    const confirmBtn = page.getByRole("button", { name: /confirm/i }).first();
    await confirmBtn.waitFor({ state: "visible", timeout: 10_000 });
    await confirmBtn.click();

    const confirmed = await page.getByText(/confirmed|appointment booked|booking confirmed/i).first()
      .waitFor({ state: "visible", timeout: 12_000 })
      .then(() => true)
      .catch(() => false);
    if (confirmed) {
      booked = { date, slotText };
      break;
    }
  }
  if (!booked) throw new Error(`Could not book an available future slot across dates: ${dates.join(", ")}`);
  console.log(`Booked locally on /book: ${booked.date} (${booked.slotText}) for ${email}`);

  const emailLog = await waitForLogEntry(
    preBookLogCount,
    (e) => e.event === "appointment_email_simulated" && e.to === email,
  );
  if (!emailLog) throw new Error(`No simulated booking email found in ${logPath} for ${email}.`);
  console.log("Simulated booking email logged:", { event: emailLog.event, delivery: emailLog.delivery, to: emailLog.to, subject: emailLog.subject });
} finally {
  await browser.close();
}

const env = dotenv.parse(readFileSync(".env.local"));
const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();
try {
  const { rows: [appt] } = await client.query(`
    SELECT a.id, a.status, a.starts_at, n.channel, n.event, n.status AS notif_status, n.error_code
    FROM appointments a
    LEFT JOIN notifications n ON n.appointment_id = a.id AND n.channel = 'email' AND n.event = 'booking_created'
    ORDER BY a.created_at DESC
    LIMIT 1
  `);
  console.log("Local DB latest booking + email notification:", appt);
  if (!appt || appt.notif_status !== "suppressed" || appt.error_code !== "LOCAL_EMAIL_PREVIEW") {
    throw new Error(`Expected suppressed/LOCAL_EMAIL_PREVIEW, got ${appt?.notif_status}/${appt?.error_code}`);
  }
  console.log("PASS: Local booking committed, simulated email logged to .local/email-preview.log, and zero external email sent.");
} finally {
  await client.end();
}
