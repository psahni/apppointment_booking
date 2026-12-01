import { config } from "dotenv";
import { setTimeout } from "node:timers/promises";
import { createDatabase } from "../src/db/connection";
import { readAuthEnvironment } from "../src/platform/env";
import { createContactProtection } from "../src/modules/booking/contact-protection";
import { createEmailDelivery } from "../src/modules/notifications/email-delivery";
import { createResendEmailSender, emailDeliveryEnabled } from "../src/modules/notifications/email-provider";

config({ path: ".env.local", quiet: true });
async function main() {
  if (!emailDeliveryEnabled()) { process.stdout.write("Email delivery is disabled. No messages sent.\n"); return; }
  const env = readAuthEnvironment();
  const { db, pool } = createDatabase(env.DATABASE_URL);
  const worker = createEmailDelivery(db, createResendEmailSender(), createContactProtection(process.env.BOOKING_DATA_KEY), env.APP_URL);
  let stopping = false;
  process.once("SIGINT", () => { stopping = true; });
  process.once("SIGTERM", () => { stopping = true; });
  try {
    do {
      const worked = await worker.runOnce();
      if (!worked) {
        if (!process.argv.includes("--watch")) break;
        await setTimeout(2_000);
      }
    } while (!stopping);
  } finally { await pool.end(); }
}
main().catch(() => {
  process.stderr.write("Email worker stopped. Check server configuration and database; delivery attempts are recorded in the database.\n");
  process.exitCode = 1;
});
