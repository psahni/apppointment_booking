import { existsSync } from "node:fs";
import dotenv from "dotenv";
import { getDatabase } from "@/db/server";
import { runDueNotifications } from "@/modules/notifications/dispatch";

if (existsSync(".env.local")) dotenv.config({ path: ".env.local" });
else if (existsSync(".env")) dotenv.config({ path: ".env" });

const args = process.argv.slice(2);
const loop = args.includes("--loop");
const intervalArg = args.find((arg) => arg.startsWith("--interval="));
const intervalMs = Math.max(5_000, Number(intervalArg?.split("=")[1] ?? 60_000) || 60_000);

async function sweepOnce() {
  const processed = await runDueNotifications(() => getDatabase().db);
  console.log(JSON.stringify({ event: "notifications_sweep", processed, at: new Date().toISOString() }));
}

async function main() {
  if (!loop) {
    await sweepOnce();
    await getDatabase().pool.end();
    return;
  }

  let stopping = false;
  const stop = () => { stopping = true; };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  while (!stopping) {
    try {
      await sweepOnce();
    } catch {
      console.error(JSON.stringify({ event: "notifications_sweep_failed", at: new Date().toISOString() }));
    }
    if (!stopping) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
  await getDatabase().pool.end();
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : "Notification dispatcher failed.");
  try { await getDatabase().pool.end(); } catch { /* ignore */ }
  process.exit(1);
});
