import { readFileSync } from "node:fs";
import dotenv from "dotenv";
import pg from "pg";

export const PREVIEW_URL = (process.env.PREVIEW_URL || "https://apppointment-booking-git-vercel-preview-nuvortiq.vercel.app").replace(/\/$/, "");
export const MAPLE_DEMO_CODE = "462839";

export function parseArgs(argv = process.argv.slice(2)) {
  return Object.fromEntries(
    argv
      .filter((arg) => arg.startsWith("--") && arg.includes("="))
      .map((arg) => arg.slice(2).split("=")),
  );
}

export function futureDates(startOffsetDays = 2, count = 10) {
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.now() + (startOffsetDays + i) * 86_400_000).toISOString().slice(0, 10),
  );
}

export async function signInMapleDemo(page, email, nextPath = "/book") {
  await page.goto(`${PREVIEW_URL}/login?next=${encodeURIComponent(nextPath)}`, { waitUntil: "networkidle" });
  await page.locator("select#patient-email").selectOption(email);
  await page.getByRole("button", { name: "Continue" }).click();
  const codeInput = page.locator("input#patient-code");
  await codeInput.waitFor({ state: "visible", timeout: 15_000 });
  await codeInput.fill(MAPLE_DEMO_CODE);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname === nextPath, { timeout: 20_000 });
}

export async function bookFirstOpenFutureSlot(page, { dates, name = "Maple Automated Test", phone = "+447700900123", whatsappConsent = true }) {
  for (const date of dates) {
    await page.goto(`${PREVIEW_URL}/book?date=${date}`, { waitUntil: "networkidle" });
    const slotBtn = page.locator("button:not([disabled])").filter({ hasText: /\d{1,2}:\d{2}\s*(AM|PM)/i }).first();
    if (!(await slotBtn.isVisible().catch(() => false))) continue;

    const slotText = (await slotBtn.innerText()).trim();
    await slotBtn.click();
    await page.getByLabel(/name/i).first().fill(name);
    await page.getByLabel(/phone/i).first().fill(phone);

    const waCheckbox = page.getByRole("checkbox", { name: /whatsapp/i }).first();
    await waCheckbox.waitFor({ state: "visible", timeout: 10_000 });
    if (whatsappConsent && !(await waCheckbox.isChecked())) await waCheckbox.check();
    if (!whatsappConsent && (await waCheckbox.isChecked())) await waCheckbox.uncheck();

    const reviewBtn = page.getByRole("button", { name: /review|continue/i }).first();
    if (await reviewBtn.isVisible().catch(() => false)) await reviewBtn.click();

    const confirmBtn = page.getByRole("button", { name: /confirm/i }).first();
    await confirmBtn.waitFor({ state: "visible", timeout: 10_000 });
    await confirmBtn.click();

    const confirmed = await page.getByText(/confirmed|appointment booked|booking confirmed/i).first()
      .waitFor({ state: "visible", timeout: 12_000 })
      .then(() => true)
      .catch(() => false);

    if (confirmed) return { date, slotText };
  }
  throw new Error(`Could not book an available future slot across dates: ${dates.join(", ")}`);
}

export async function withNeonPreviewDb(fn) {
  const env = dotenv.parse(readFileSync(".local/.neon-preview.env"));
  if (!env.MIGRATION_DATABASE_URL) throw new Error("Missing MIGRATION_DATABASE_URL in .local/.neon-preview.env");
  const client = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export function readPreviewAdminCredentials() {
  const env = dotenv.parse(readFileSync(".env.preview"));
  const email = process.env.PREVIEW_ADMIN_EMAIL || env.BOOTSTRAP_ADMIN_EMAIL;
  const pin = process.env.PREVIEW_ADMIN_PIN || env.BOOTSTRAP_ADMIN_PIN;
  if (!email || !pin) throw new Error("Missing admin credentials (BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PIN in .env.preview).");
  return { email, pin };
}
