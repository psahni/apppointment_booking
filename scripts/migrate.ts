import { config } from "dotenv";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "../src/db/connection";
import { readMigrationUrl } from "../src/platform/env";

const preview = process.argv.includes("--preview");
config({ path: preview ? ".local/.neon-preview.env" : ".env.local", quiet: true, override: preview });

async function main() {
  const migrationUrl = readMigrationUrl();
  if (preview) {
    let hostname: string;
    try { hostname = new URL(migrationUrl).hostname; }
    catch { throw new Error("Preview migration URL is invalid."); }
    if (!hostname.endsWith(".neon.tech")) throw new Error("Preview migrations require a Neon database URL from .local/.neon-preview.env.");
    if (process.argv.includes("--dry-run")) {
      process.stdout.write("Neon preview migration target validated. No database changes applied.\n");
      return;
    }
  }
  const { db, pool } = createDatabase(migrationUrl, 1);
  try {
    await migrate(db, { migrationsFolder: "./drizzle" });
    process.stdout.write("Database migrations applied.\n");
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  process.stderr.write("Migration failed. Check database availability, credentials and migration history.\n");
  process.exitCode = 1;
});
