import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "../../src/db/connection";
import { patientUser, staffAccess, staffUser } from "../../src/db/schema/auth";

async function unusedPort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to allocate test port.");
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

function signalServer(server: ChildProcess, signal: NodeJS.Signals) {
  if (process.platform !== "win32" && server.pid) {
    try { process.kill(-server.pid, signal); return; } catch { /* Fall back to direct child signal. */ }
  }
  try { server.kill(signal); } catch { /* Process already exited. */ }
}

async function stopServer(server?: ChildProcess) {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => { signalServer(server, "SIGKILL"); resolve(); }, 5_000);
    server.once("exit", () => { clearTimeout(timeout); resolve(); });
    signalServer(server, "SIGTERM");
  });
}

export default async function setup() {
  const root = process.cwd();
  const folder = await mkdtemp(join(tmpdir(), "nuvortiq-browser-"));
  const pgPassword = randomBytes(24).toString("hex");
  const pgPort = await unusedPort();
  const postgres = new EmbeddedPostgres({
    databaseDir: join(folder, "postgres"), user: "nuvortiq_test", password: pgPassword,
    port: pgPort, authMethod: "scram-sha-256", persistent: false, autoRehydrateSymlinks: true,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["-c", "listen_addresses=127.0.0.1", "-c", "unix_socket_directories=", "-c", "max_connections=20"],
    onLog: () => {}, onError: () => {},
  });
  let app: ChildProcess | undefined;
  let database: ReturnType<typeof createDatabase> | undefined;
  let cleaned = false;
  async function cleanup() {
    if (cleaned) return;
    cleaned = true;
    await stopServer(app);
    await database?.pool.end().catch(() => {});
    await postgres.stop().catch(() => {});
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
  try {
    await postgres.initialise(); await postgres.start(); await postgres.createDatabase("nuvortiq_browser");
    const databaseUrl = `postgresql://nuvortiq_test:${pgPassword}@127.0.0.1:${pgPort}/nuvortiq_browser`;
    database = createDatabase(databaseUrl);
    await migrate(database.db, { migrationsFolder: "./drizzle" });
    const baseURL = `http://127.0.0.1:${await unusedPort()}`;
    const env: NodeJS.ProcessEnv = {
      ...process.env, NODE_ENV: "development", APP_URL: baseURL,
      DATABASE_URL: databaseUrl, MIGRATION_DATABASE_URL: databaseUrl,
      PATIENT_AUTH_SECRET: randomBytes(48).toString("hex"), STAFF_AUTH_SECRET: randomBytes(48).toString("hex"),
      AUTH_TEST_MODE: "true", BOOTSTRAP_ADMIN_EMAIL: "doctor@example.test", BOOTSTRAP_ADMIN_NAME: "Synthetic Doctor", BOOTSTRAP_ADMIN_PIN: "4821",
      BOOKING_DATA_KEY: randomBytes(32).toString("base64"),
      NEXT_TELEMETRY_DISABLED: "1",
      // Never inherit live provider, SMTP, preview, or demo settings from the host environment.
      EMAIL_DELIVERY_ON: "false", EMAIL_DELIEVERY_ON: "false", PREVIEW_EMAIL_OVERRIDE: "", RESEND_API_KEY: "", EMAIL_FROM: "", SMTP_HOST: "",
      WHATSAPP_ENABLED: "false", WHATSAPP_CONVERSATION_ENABLED: "false", WHATSAPP_PUBLIC_NUMBER: "",
      WHATSAPP_ACCESS_TOKEN: "", WHATSAPP_APP_SECRET: "", WHATSAPP_VERIFY_TOKEN: "",
      WHATSAPP_TEST_PHONE_NUMBER_ID: "", WHATSAPP_TEST_RECIPIENT: "", WHATSAPP_PHONE_NUMBER_ID: "",
      LOCAL_AUTH_EMAIL_PREVIEW: "false", PATIENT_DEMO_MODE: "false", VERCEL_ENV: "",
    };
    await promisify(execFile)(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/bootstrap-admin.ts"], { cwd: root, env, timeout: 20_000 });
    const id = randomUUID();
    await database.db.insert(staffUser).values({ id, name: "Synthetic Staff", email: "staff@example.test" });
    await database.db.insert(staffAccess).values({ userId: id, role: "staff" });
    await database.db.insert(patientUser).values(["patient@example.test", "other@example.test", "doctor@example.test"].map((email) => ({ id: randomUUID(), name: "Synthetic Patient", email })));

    // The test server gets its own source copy, .next directory and synthetic database.
    const source = join(folder, "app");
    for (const name of ["src", "next.config.ts", "postcss.config.mjs", "tsconfig.json", "package.json", "next-env.d.ts"]) {
      await cp(join(root, name), join(source, name), { recursive: true });
    }
    await symlink(resolve("node_modules"), join(source, "node_modules"), "dir");
    const child = spawn(process.execPath, [resolve("node_modules/next/dist/bin/next"), "dev", "--webpack", "--hostname", "127.0.0.1", "--port", new URL(baseURL).port], {
      cwd: source, env, stdio: "ignore", detached: process.platform !== "win32",
    });
    app = child;
    const deadline = Date.now() + 90_000;
    while (true) {
      if (child.exitCode !== null) throw new Error("Browser test server exited before startup.");
      try { if ((await fetch(`${baseURL}/admin`)).ok) break; } catch { /* Server is still starting. */ }
      if (Date.now() > deadline) throw new Error("Browser test server did not become ready.");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    process.env.NUVORTIQ_E2E_URL = baseURL;
    process.env.NUVORTIQ_E2E_DATABASE_URL = databaseUrl;
    return cleanup;
  } catch {
    await cleanup();
    throw new Error("Browser test setup failed. Check local PostgreSQL and Next.js prerequisites.");
  }
}
