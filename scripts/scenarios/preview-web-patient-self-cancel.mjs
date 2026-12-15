import { chromium } from "@playwright/test";
import { bookFirstOpenFutureSlot, futureDates, parseArgs, PREVIEW_URL, signInMapleDemo, withNeonPreviewDb } from "./_preview-helpers.mjs";

const args = parseArgs();
const email = args.email || "alex@mapleclinic.example";
const dates = args.date ? [args.date] : futureDates(4, 10);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
try {
  await signInMapleDemo(page, email, "/book");
  const booked = await bookFirstOpenFutureSlot(page, { dates, name: "Alex Automated Cancel", whatsappConsent: true });
  console.log(`Booked via web /book: ${booked.date} (${booked.slotText}) for ${email}`);

  await page.goto(`${PREVIEW_URL}/appointments`, { waitUntil: "networkidle" });
  const upcomingList = page.getByRole("list", { name: "Upcoming appointments" });
  await upcomingList.waitFor({ state: "visible", timeout: 15_000 });

  const withdrawBtn = upcomingList.getByRole("button", { name: "Withdraw WhatsApp consent" }).first();
  await withdrawBtn.waitFor({ state: "visible", timeout: 10_000 });
  await withdrawBtn.click();
  await upcomingList.getByText("WhatsApp consent withdrawn.").first().waitFor({ state: "visible", timeout: 10_000 });
  console.log("WhatsApp consent withdrawn on /appointments.");

  await upcomingList.getByRole("button", { name: "Cancel appointment" }).first().click();
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor({ state: "visible", timeout: 10_000 });
  await dialog.getByRole("button", { name: "Cancel appointment" }).click();
  await page.getByText("Appointment cancelled").first().waitFor({ state: "visible", timeout: 15_000 });
  console.log("Patient self-cancellation completed on /appointments.");
} finally {
  await browser.close();
}

await withNeonPreviewDb(async (client) => {
  const { rows: [appt] } = await client.query(`
    SELECT a.id, a.status, a.starts_at, wc.consented, wc.withdrawn
    FROM appointments a
    LEFT JOIN whatsapp_consents wc ON wc.appointment_id = a.id
    ORDER BY a.created_at DESC
    LIMIT 1
  `);
  console.log("Latest appointment:", appt);
  if (!appt || appt.status !== "cancelled" || !appt.withdrawn) {
    throw new Error(`Expected cancelled + withdrawn=true, got status=${appt?.status}, withdrawn=${appt?.withdrawn}`);
  }
  console.log("PASS: Patient consent withdrawal and self-cancellation verified in Neon Preview.");
});
