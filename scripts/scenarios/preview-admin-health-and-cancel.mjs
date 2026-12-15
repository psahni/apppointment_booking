import { chromium } from "@playwright/test";
import { parseArgs, PREVIEW_URL, readPreviewAdminCredentials, withNeonPreviewDb } from "./_preview-helpers.mjs";

const args = parseArgs();
const checkOnly = args["check-only"] === "true";
const { email, pin } = readPreviewAdminCredentials();

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
let cancelledId = null;

try {
  await page.goto(`${PREVIEW_URL}/admin`, { waitUntil: "networkidle" });
  await page.locator("input#email").fill(email);
  await page.locator("input#pin").fill(pin);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/admin/workspace"), { timeout: 20_000 });

  const bannerText = /WhatsApp access token expired/i;
  if (await page.getByText(bannerText).isVisible().catch(() => false)) {
    throw new Error("Expired WhatsApp access token banner is visible on /admin/workspace!");
  }
  console.log("Admin /admin/workspace loaded cleanly (no expired WhatsApp token banner).");

  await page.goto(`${PREVIEW_URL}/admin/appointments`, { waitUntil: "networkidle" });
  if (await page.getByText(bannerText).isVisible().catch(() => false)) {
    throw new Error("Expired WhatsApp access token banner is visible on /admin/appointments!");
  }
  console.log("Admin /admin/appointments loaded cleanly (no expired WhatsApp token banner).");

  if (!checkOnly) {
    const target = await withNeonPreviewDb(async (client) => {
      const { rows: [row] } = await client.query(`
        SELECT id, to_char(starts_at AT TIME ZONE timezone, 'YYYY-MM-DD') AS local_date
        FROM appointments
        WHERE status = 'confirmed' AND starts_at > now()
        ORDER BY starts_at ASC
        LIMIT 1
      `);
      return row ?? null;
    });

    if (!target) {
      console.log("No future confirmed appointment found to cancel; admin health check still passed.");
    } else {
      cancelledId = target.id;
      await page.goto(`${PREVIEW_URL}/admin/appointments?date=${target.local_date}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Cancel appointment" }).first().click();
      const dialog = page.locator("dialog[open]");
      await dialog.waitFor({ state: "visible", timeout: 10_000 });
      const reasonInput = dialog.locator("textarea, input[type='text']").first();
      if (await reasonInput.isVisible().catch(() => false)) {
        await reasonInput.fill("Automated preview cancellation check");
      }
      await dialog.getByRole("button", { name: "Cancel appointment" }).click();
      await page.getByText("Appointment cancelled").first().waitFor({ state: "visible", timeout: 15_000 });
      await page.waitForTimeout(4_000);
      console.log(`Doctor cancelled appointment ${cancelledId} on ${target.local_date}.`);
    }
  }
} finally {
  await browser.close();
}

if (cancelledId) {
  await withNeonPreviewDb(async (client) => {
    const { rows: [appt] } = await client.query(`SELECT id, status FROM appointments WHERE id = $1`, [cancelledId]);
    const { rows: notices } = await client.query(`
      SELECT channel, event, status, attempts, error_code, sent_at
      FROM notifications
      WHERE appointment_id = $1 AND event = 'appointment_cancelled'
      ORDER BY channel ASC
    `, [cancelledId]);
    console.log("Cancelled appointment:", appt);
    console.table(notices);
    if (!appt || appt.status !== "cancelled") throw new Error("Appointment was not marked cancelled in DB.");
    console.log("PASS: Admin health check and doctor cancellation verified in Neon Preview.");
  });
} else {
  console.log("PASS: Admin workspace and appointments health check verified (no expired-token banner).");
}
