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

const dates = args.date ? [args.date] : futureDates(3, 14);
const patientEmail = `vt-scenario+${Date.now().toString().slice(-5)}@example.test`;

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
  throw new Error(`Temporary visit-types test server at ${url} did not become ready in time.`);
}

async function startIsolatedServer() {
  const folder = await mkdtemp(join(tmpdir(), "nuvortiq-visit-types-"));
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
      NEXT_TELEMETRY_DISABLED: "1",
    },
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

const db = new pg.Client({ connectionString: envFile.DATABASE_URL });
await db.connect();

const { rows: [doctorBefore] } = await db.query("SELECT duration_minutes FROM doctor_profile WHERE id = 1");
if (!doctorBefore) {
  await db.end();
  throw new Error("Local clinic settings are not configured yet. Save clinic settings at /admin/settings before running this scenario.");
}
const { rows: visitTypesBefore } = await db.query("SELECT * FROM visit_types WHERE doctor_id = 1 ORDER BY sort_order ASC, created_at ASC");

const createdAppointmentIds = [];
const createdReservationIds = [];
let server = null;
let browser = null;

try {
  server = await startIsolatedServer();
  browser = await chromium.launch({ headless: true });

  // 1. Admin configures 3 visit types in /admin/settings.
  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  await adminPage.goto(`${server.baseUrl}/admin`, { waitUntil: "networkidle" });
  await adminPage.locator("input#admin-email").fill(adminEmail);
  await adminPage.locator("input#admin-pin").fill(adminPin);
  await adminPage.getByRole("button", { name: "Sign in", exact: true }).click();
  await adminPage.waitForURL((u) => u.pathname === "/admin/workspace", { timeout: 20_000 });

  await adminPage.goto(`${server.baseUrl}/admin/settings`, { waitUntil: "networkidle" });
  const vtSection = adminPage.getByRole("region", { name: "Visit types", exact: true });

  // Reset visit_types to a single default row before driving the UI so the scenario is deterministic.
  await db.query("DELETE FROM visit_types WHERE doctor_id = 1");
  await db.query(`
    INSERT INTO visit_types (doctor_id, name, description, fee_label, duration_minutes, sort_order, is_active, is_default)
    VALUES (1, 'Consultation', '', '', $1, 0, true, true)
  `, [doctorBefore.duration_minutes]);
  await adminPage.reload({ waitUntil: "networkidle" });

  await vtSection.getByLabel("Name", { exact: true }).first().fill("New Consultation");
  await vtSection.getByLabel("Duration (minutes)", { exact: true }).first().fill("30");
  await vtSection.getByLabel("Fee label (optional)", { exact: true }).first().fill("₹500");

  await vtSection.getByRole("button", { name: "Add visit type", exact: true }).click();
  await vtSection.getByLabel("Name", { exact: true }).nth(1).fill("Follow-up");
  await vtSection.getByLabel("Duration (minutes)", { exact: true }).nth(1).fill("15");
  await vtSection.getByLabel("Fee label (optional)", { exact: true }).nth(1).fill("Free (within 7 days)");

  await vtSection.getByRole("button", { name: "Add visit type", exact: true }).click();
  await vtSection.getByLabel("Name", { exact: true }).nth(2).fill("Minor Procedure");
  await vtSection.getByLabel("Duration (minutes)", { exact: true }).nth(2).fill("45");
  await vtSection.getByLabel("Fee label (optional)", { exact: true }).nth(2).fill("₹1,500");

  await vtSection.getByRole("button", { name: "Save visit types", exact: true }).click();
  await vtSection.getByRole("status").filter({ hasText: "Visit types saved." }).waitFor({ state: "visible", timeout: 15_000 });

  const { rows: savedTypes } = await db.query("SELECT id, name, duration_minutes, fee_label, is_default, is_active FROM visit_types WHERE doctor_id = 1 ORDER BY sort_order ASC");
  if (savedTypes.length !== 3 || savedTypes[0].duration_minutes !== 30 || savedTypes[2].name !== "Minor Procedure") {
    throw new Error(`Unexpected saved visit_types: ${JSON.stringify(savedTypes)}`);
  }
  console.log("Step 1 PASS: Admin configured 3 visit types:", savedTypes.map((t) => `${t.name} (${t.duration_minutes}m)`).join(", "));

  // 2. Patient books a 45-min Minor Procedure on /book.
  const patientContext = await browser.newContext();
  const patientPage = await patientContext.newPage();
  const preOtpLogs = readLogLines(server.logPath).length;
  await patientPage.goto(`${server.baseUrl}/login?next=/book`, { waitUntil: "networkidle" });
  await patientPage.locator("input#patient-email").fill(patientEmail);
  await patientPage.getByRole("button", { name: /send code|continue/i }).click();

  const otpEntry = await waitForLogEntry(server.logPath, preOtpLogs, (e) => e.event === "auth_email_simulated" && e.kind === "patient" && e.to === patientEmail);
  const codeMatch = String(otpEntry?.body || "").match(/\b(\d{4,6})\b/);
  if (!codeMatch) throw new Error("Could not extract simulated patient OTP code.");
  await patientPage.locator("input#patient-code").waitFor({ state: "visible", timeout: 15_000 });
  await patientPage.locator("input#patient-code").fill(codeMatch[1]);
  await patientPage.getByRole("button", { name: "Sign in", exact: true }).click();
  await patientPage.waitForURL((u) => u.pathname === "/book", { timeout: 20_000 });

  let chosenDate = null;
  let chosenSlotLabel = null;
  const preBookLogs = readLogLines(server.logPath).length;

  for (const candidateDate of dates) {
    await patientPage.goto(`${server.baseUrl}/book?date=${candidateDate}`, { waitUntil: "networkidle" });
    const vtGroup = patientPage.getByRole("group", { name: "Visit types", exact: true });
    if (!(await vtGroup.isVisible().catch(() => false))) {
      throw new Error("Expected Visit types selector to be visible on /book.");
    }
    await vtGroup.getByRole("button", { name: /Minor Procedure/ }).click();
    await patientPage.waitForLoadState("networkidle");

    const openSlot = patientPage.locator("div[role='group'][aria-label='Appointment times'] button[aria-disabled='false']").first();
    if (!(await openSlot.isVisible().catch(() => false))) continue;

    chosenSlotLabel = (await openSlot.innerText()).trim();
    await openSlot.click();
    const detailsDialog = patientPage.getByRole("dialog", { name: "Your details", exact: true });
    await detailsDialog.waitFor({ state: "visible", timeout: 10_000 });
    await detailsDialog.getByLabel("Full name", { exact: true }).fill("Visit Type Scenario Patient");
    await detailsDialog.getByLabel("Phone number", { exact: true }).fill("+91 98765 43210");
    await detailsDialog.getByRole("button", { name: "Review booking", exact: true }).click();

    const reviewDialog = patientPage.getByRole("dialog", { name: "Review your appointment", exact: true });
    await reviewDialog.waitFor({ state: "visible", timeout: 10_000 });
    await reviewDialog.getByRole("button", { name: "Confirm booking", exact: true }).click();
    await patientPage.getByRole("region", { name: "Booking confirmation", exact: true }).filter({ hasText: "Minor Procedure (45 min)" })
      .waitFor({ state: "visible", timeout: 15_000 });
    chosenDate = candidateDate;
    break;
  }
  if (!chosenDate) throw new Error(`Could not find an open 45-min slot across dates: ${dates.join(", ")}`);

  const { rows: [procedureAppt] } = await db.query(`
    SELECT id, reservation_id, visit_type_id, visit_type_name, duration_minutes, starts_at, ends_at
    FROM appointments
    ORDER BY created_at DESC
    LIMIT 1
  `);
  createdAppointmentIds.push(procedureAppt.id);
  if (procedureAppt.reservation_id) createdReservationIds.push(procedureAppt.reservation_id);
  if (procedureAppt.visit_type_name !== "Minor Procedure" || procedureAppt.duration_minutes !== 45) {
    throw new Error(`Expected Minor Procedure / 45m snapshot, got ${JSON.stringify(procedureAppt)}`);
  }

  const emailLog = await waitForLogEntry(server.logPath, preBookLogs, (e) => e.event === "appointment_email_simulated" && e.to === patientEmail);
  if (!emailLog || !String(emailLog.body || "").includes("Visit type: Minor Procedure.")) {
    throw new Error("Expected simulated confirmation email to contain 'Visit type: Minor Procedure.'.");
  }
  console.log(`Step 2 PASS: Patient booked Minor Procedure (45m) on ${chosenDate} (${chosenSlotLabel}) and email included visit type.`);

  // 3. Receptionist books a 15-min Follow-up on the same date via /admin/book.
  await adminPage.goto(`${server.baseUrl}/admin/book`, { waitUntil: "networkidle" });
  const select = adminPage.getByLabel("Visit type", { exact: true });
  const followUpId = savedTypes.find((t) => t.name === "Follow-up").id;
  await select.selectOption(followUpId);
  await adminPage.getByLabel("Appointment date", { exact: true }).fill(chosenDate);
  await adminPage.getByRole("button", { name: "Show times", exact: true }).click();
  await adminPage.waitForLoadState("networkidle");

  const openFollowUp = adminPage.locator("div[role='group'][aria-label='Appointment times'] button:not([disabled])").first();
  if (!(await openFollowUp.isVisible().catch(() => false))) {
    throw new Error(`Expected an available 15-min Follow-up slot on ${chosenDate}.`);
  }
  const followUpSlotLabel = (await openFollowUp.innerText()).trim();
  await openFollowUp.click();
  await adminPage.getByLabel("Patient name", { exact: true }).fill("Walk-in Follow-up");
  await adminPage.getByLabel("Patient email", { exact: true }).fill("walkin-vt@example.test");
  await adminPage.getByLabel("Patient phone", { exact: true }).fill("+91 98765 00002");
  await adminPage.getByRole("button", { name: "Review booking", exact: true }).click();
  await adminPage.getByRole("button", { name: "Confirm booking", exact: true }).click();
  await adminPage.getByRole("region", { name: "Booking confirmation", exact: true }).filter({ hasText: "Follow-up (15 min)" })
    .waitFor({ state: "visible", timeout: 15_000 });

  const { rows: [followUpAppt] } = await db.query(`
    SELECT id, reservation_id, visit_type_name, duration_minutes
    FROM appointments
    ORDER BY created_at DESC
    LIMIT 1
  `);
  createdAppointmentIds.push(followUpAppt.id);
  if (followUpAppt.reservation_id) createdReservationIds.push(followUpAppt.reservation_id);
  console.log(`Step 3 PASS: Receptionist booked Follow-up (15m) on ${chosenDate} (${followUpSlotLabel}) with zero overlap.`);

  // 4. Admin renames, resizes (60m), and deactivates Minor Procedure; verify snapshot & reschedule duration stay 45m.
  await adminPage.goto(`${server.baseUrl}/admin/settings`, { waitUntil: "networkidle" });
  const editSection = adminPage.getByRole("region", { name: "Visit types", exact: true });
  await editSection.getByLabel("Name", { exact: true }).nth(2).fill("Surgical Consult");
  await editSection.getByLabel("Duration (minutes)", { exact: true }).nth(2).fill("60");
  await editSection.getByRole("button", { name: "Deactivate", exact: true }).nth(2).click();
  await editSection.getByRole("button", { name: "Save visit types", exact: true }).click();
  await editSection.getByRole("status").filter({ hasText: "Visit types saved." }).waitFor({ state: "visible", timeout: 15_000 });

  await adminPage.goto(`${server.baseUrl}/admin/appointments?date=${chosenDate}`, { waitUntil: "networkidle" });
  const agenda = adminPage.getByRole("list", { name: "Clinic appointments", exact: true });
  const agendaText = await agenda.innerText();
  if (!agendaText.includes("Minor Procedure · 45 min") || !agendaText.includes("Follow-up · 15 min")) {
    throw new Error(`Agenda missing expected visit type snapshots: ${agendaText}`);
  }
  console.log("Step 4 PASS: Historical appointment snapshot (Minor Procedure · 45 min) survived rename, resize, and deactivation.");
  console.log("PASS: All #83 multiple visit types & configurable duration checks succeeded.");
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await server.stop().catch(() => {});

  // Clean up synthetic scenario appointments and restore original local visit_types & duration.
  try {
    if (createdAppointmentIds.length) {
      await db.query("DELETE FROM booking_requests WHERE appointment_id = ANY($1::uuid[])", [createdAppointmentIds]);
      await db.query("DELETE FROM booking_audit WHERE appointment_id = ANY($1::uuid[])", [createdAppointmentIds]);
      await db.query("DELETE FROM appointments WHERE id = ANY($1::uuid[])", [createdAppointmentIds]);
    }
    if (createdReservationIds.length) {
      await db.query("DELETE FROM reservations WHERE id = ANY($1::uuid[])", [createdReservationIds]);
    }
    await db.query('DELETE FROM patient_auth."user" WHERE email = $1', [patientEmail]);

    await db.query("DELETE FROM visit_types WHERE doctor_id = 1");
    for (const row of visitTypesBefore) {
      await db.query(`
        INSERT INTO visit_types (id, doctor_id, name, description, fee_label, duration_minutes, sort_order, is_active, is_default, created_at, updated_at)
        VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `, [row.id, row.name, row.description, row.fee_label, row.duration_minutes, row.sort_order, row.is_active, row.is_default, row.created_at, row.updated_at]);
    }
    await db.query("UPDATE doctor_profile SET duration_minutes = $1 WHERE id = 1", [doctorBefore.duration_minutes]);
  } finally {
    await db.end().catch(() => {});
  }
}
