import { chromium } from "@playwright/test";
import { bookFirstOpenFutureSlot, futureDates, parseArgs, signInMapleDemo, withNeonPreviewDb } from "./_preview-helpers.mjs";

const args = parseArgs();
const email = args.email || "hello@mapleclinic.example";
const dates = args.date ? [args.date] : futureDates(2, 10);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
try {
  await signInMapleDemo(page, email, "/book");
  const booked = await bookFirstOpenFutureSlot(page, { dates, whatsappConsent: true });
  console.log(`Booked via web /book: ${booked.date} (${booked.slotText}) for ${email}`);
  await page.waitForTimeout(4_000);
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
  if (!appt) throw new Error("No appointment found in Neon Preview DB.");

  const { rows: notices } = await client.query(`
    SELECT channel, event, status, attempts, error_code, sent_at
    FROM notifications
    WHERE appointment_id = $1
    ORDER BY channel ASC
  `, [appt.id]);

  console.log("Appointment:", appt);
  console.table(notices);

  const wa = notices.find((r) => r.channel === "whatsapp" && r.event === "booking_created");
  if (!appt.consented || !wa || wa.status !== "accepted") {
    throw new Error(`WhatsApp booking confirmation not accepted (status=${wa?.status ?? "missing"}, error=${wa?.error_code ?? "none"}).`);
  }
  console.log("PASS: Web booking committed and outbound WhatsApp confirmation accepted by Meta.");
});
