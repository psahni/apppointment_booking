import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { Client } from "pg";
import { test, expect } from "./fixtures";

async function withDatabase<T>(work: (db: Client) => Promise<T>) {
  const connectionString = process.env.NUVORTIQ_E2E_DATABASE_URL;
  if (!connectionString || new URL(connectionString).pathname !== "/nuvortiq_browser") {
    throw new Error("Expected isolated browser database.");
  }
  const db = new Client({ connectionString });
  try {
    await db.connect();
    return await work(db);
  } finally {
    await db.end();
  }
}

const day = () => new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

async function seedClinic() {
  await withDatabase(async (db) => {
    await db.query("INSERT INTO clinic_settings (id, name, timezone) VALUES (1, 'Notification Test Clinic', 'UTC')");
    await db.query("INSERT INTO doctor_profile (id, name, min_lead_minutes) VALUES (1, 'Synthetic Doctor', 0)");
    for (let weekday = 0; weekday < 7; weekday++) {
      await db.query("INSERT INTO weekly_hours (doctor_id, day, start_minute, end_minute) VALUES (1, $1, 540, 720)", [weekday]);
    }
  });
}

async function signInClinic(page: Page, staff = false) {
  await page.goto("/admin");
  await page.getByLabel("Email", { exact: true }).fill(staff ? "staff@example.test" : "doctor@example.test");
  if (staff) {
    await page.getByRole("button", { name: "Send code", exact: true }).click();
    await page.getByLabel("Code", { exact: true }).fill("0000");
  } else {
    await page.getByLabel("PIN", { exact: true }).fill("4821");
  }
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/workspace$/);
}

async function createClinicBooking(page: Page, time: string, name: string) {
  const origin = new URL(page.url()).origin;
  const response = await page.request.post("/api/admin/bookings", {
    headers: { origin },
    data: {
      requestId: randomUUID(),
      startsAt: `${day()}T${time}:00Z`,
      name,
      email: "patient@example.test",
      phone: "+919876543210",
    },
  });
  expect(response.status()).toBe(200);
  return ((await response.json()).receipt as { id: string }).id;
}

async function seedNotification(input: {
  appointmentId: string;
  channel: "email" | "whatsapp";
  event: "booking_created" | "appointment_cancelled";
  status: "pending" | "sending" | "accepted" | "failed" | "uncertain" | "suppressed";
  attempts: number;
  errorCode?: string | null;
  providerReference?: string | null;
}) {
  await withDatabase(async (db) => {
    await db.query(
      `INSERT INTO notifications (appointment_id, channel, event, status, attempts, error_code, provider_reference)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.appointmentId,
        input.channel,
        input.event,
        input.status,
        input.attempts,
        input.errorCode ?? null,
        input.providerReference ?? null,
      ],
    );
  });
}

test("admin and staff see seeded email and WhatsApp statuses across Confirmed and Cancelled tabs", async ({ page }) => {
  await seedClinic();
  await signInClinic(page);

  const firstId = await createClinicBooking(page, "09:00", "Queued And Accepted Patient");
  const secondId = await createClinicBooking(page, "09:20", "Failed And Uncertain Patient");
  const cancelledId = await createClinicBooking(page, "09:40", "Cancelled Notice Patient");

  const origin = new URL(page.url()).origin;
  const cancelResponse = await page.request.post("/api/admin/appointments", {
    headers: { origin },
    data: { appointmentId: cancelledId, reason: "Doctor unavailable" },
  });
  expect(cancelResponse.status()).toBe(200);

  await seedNotification({ appointmentId: firstId, channel: "email", event: "booking_created", status: "pending", attempts: 0 });
  await seedNotification({ appointmentId: firstId, channel: "whatsapp", event: "booking_created", status: "accepted", attempts: 1, providerReference: "wamid.synthetic.1" });
  await seedNotification({ appointmentId: secondId, channel: "email", event: "booking_created", status: "failed", attempts: 1, errorCode: "RESEND_TEMPORARY_FAILURE" });
  await seedNotification({ appointmentId: secondId, channel: "whatsapp", event: "booking_created", status: "uncertain", attempts: 1, errorCode: "NETWORK_OR_TIMEOUT" });
  await seedNotification({ appointmentId: cancelledId, channel: "email", event: "appointment_cancelled", status: "failed", attempts: 3, errorCode: "RESEND_REJECTED" });
  await seedNotification({ appointmentId: cancelledId, channel: "whatsapp", event: "appointment_cancelled", status: "suppressed", attempts: 0 });
  await seedNotification({ appointmentId: cancelledId, channel: "email", event: "booking_created", status: "sending", attempts: 1 });

  await page.goto(`/admin/appointments?date=${day()}`);
  const list = page.getByRole("list", { name: "Clinic appointments", exact: true });

  const firstCard = list.getByRole("listitem").filter({ hasText: "Queued And Accepted Patient" });
  await expect(firstCard).toContainText("Confirmation email: Queued");
  await expect(firstCard.getByRole("button", { name: "Send email now", exact: true })).toBeVisible();
  await expect(firstCard).toContainText("Confirmation WhatsApp: Accepted by Meta; delivery is not confirmed");
  await expect(firstCard.getByRole("button", { name: /WhatsApp/ })).toHaveCount(0);

  const secondCard = list.getByRole("listitem").filter({ hasText: "Failed And Uncertain Patient" });
  await expect(secondCard).toContainText("Confirmation email: Failed (RESEND_TEMPORARY_FAILURE) (1/3 attempts)");
  await expect(secondCard.getByRole("button", { name: "Retry email", exact: true })).toBeVisible();
  await expect(secondCard).toContainText("Confirmation WhatsApp: Delivery uncertain; investigate before any manual action");
  await expect(secondCard.getByRole("button", { name: /WhatsApp/ })).toHaveCount(0);

  await page.getByRole("tab", { name: "Cancelled (1)", exact: true }).click();
  const cancelledCard = list.getByRole("listitem").filter({ hasText: "Cancelled Notice Patient" });
  await expect(cancelledCard).toContainText("Cancellation email: Failed (RESEND_REJECTED) (3/3 attempts)");
  await expect(cancelledCard).toContainText("Cancellation WhatsApp: Not sent");
  await expect(cancelledCard).toContainText("Confirmation email: Sending");
  await expect(cancelledCard.getByRole("button", { name: /Send|Retry/ })).toHaveCount(0);

  // Active staff can also inspect notification statuses on the daily agenda.
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await signInClinic(page, true);
  await page.goto(`/admin/appointments?date=${day()}`);
  await expect(list.getByRole("listitem").filter({ hasText: "Failed And Uncertain Patient" }))
    .toContainText("Confirmation email: Failed (RESEND_TEMPORARY_FAILURE) (1/3 attempts)");
  await expect(list.getByRole("button", { name: "Retry email", exact: true })).toBeVisible();
});

test("retry button disables while pending, surfaces errors inline and refreshes after mocked success", async ({ page }) => {
  await seedClinic();
  await signInClinic(page);
  const appointmentId = await createClinicBooking(page, "09:00", "Retry Flow Patient");
  await seedNotification({
    appointmentId,
    channel: "email",
    event: "booking_created",
    status: "failed",
    attempts: 1,
    errorCode: "RESEND_RATE_LIMIT",
  });

  await page.goto(`/admin/appointments?date=${day()}`);
  const card = page.getByRole("list", { name: "Clinic appointments", exact: true }).getByRole("listitem");
  await expect(card).toContainText("Confirmation email: Failed (RESEND_RATE_LIMIT) (1/3 attempts)");

  let callCount = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const payloads: unknown[] = [];

  await page.route("**/api/admin/appointments/notification/retry", async (route) => {
    callCount += 1;
    payloads.push(route.request().postDataJSON());
    if (callCount === 1) {
      await gate;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Notification retry temporarily unavailable." }),
      });
      return;
    }
    await withDatabase(async (db) => {
      await db.query(
        "UPDATE notifications SET status = 'accepted', attempts = 2, error_code = NULL, provider_reference = 're_synthetic_1' WHERE appointment_id = $1 AND channel = 'email' AND event = 'booking_created'",
        [appointmentId],
      );
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "pending" }),
    });
  });

  await card.getByRole("button", { name: "Retry email", exact: true }).click();
  await expect(card.getByRole("button", { name: "Queueing…", exact: true })).toBeDisabled();
  release();

  await expect(card.getByRole("alert")).toHaveText("Notification retry temporarily unavailable.");
  await expect(card.getByRole("button", { name: "Retry email", exact: true })).toBeEnabled();

  await card.getByRole("button", { name: "Retry email", exact: true }).click();
  await expect(card).toContainText("Confirmation email: Accepted by email provider; delivery is not confirmed");
  await expect(card.getByRole("button", { name: "Retry email", exact: true })).toHaveCount(0);
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(payloads).toEqual([
    { appointmentId, event: "booking_created", channel: "email" },
    { appointmentId, event: "booking_created", channel: "email" },
  ]);
});

test("real retry endpoint reports disabled channels safely and rejects anonymous or patient sessions", async ({ page }) => {
  await seedClinic();
  await signInClinic(page);
  const appointmentId = await createClinicBooking(page, "09:00", "Disabled Channel Patient");
  await seedNotification({
    appointmentId,
    channel: "email",
    event: "booking_created",
    status: "failed",
    attempts: 1,
    errorCode: "RESEND_TEMPORARY_FAILURE",
  });
  await seedNotification({
    appointmentId,
    channel: "whatsapp",
    event: "booking_created",
    status: "pending",
    attempts: 0,
  });

  await page.goto(`/admin/appointments?date=${day()}`);
  const card = page.getByRole("list", { name: "Clinic appointments", exact: true }).getByRole("listitem");

  await card.getByRole("button", { name: "Retry email", exact: true }).click();
  await expect(card.getByRole("alert").first()).toHaveText("This notification channel is disabled or not configured.");

  await card.getByRole("button", { name: "Send WhatsApp now", exact: true }).click();
  await expect(card.getByRole("alert")).toHaveCount(2);

  const saved = await withDatabase(async (db) =>
    (await db.query("SELECT channel, status, attempts FROM notifications WHERE appointment_id = $1 ORDER BY channel", [appointmentId])).rows,
  );
  expect(saved).toEqual([
    { channel: "email", status: "failed", attempts: 1 },
    { channel: "whatsapp", status: "pending", attempts: 0 },
  ]);

  const origin = new URL(page.url()).origin;
  const payload = { appointmentId, event: "booking_created", channel: "email" };

  // Anonymous access is denied.
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  expect((await page.request.post("/api/admin/appointments/notification/retry", { headers: { origin }, data: payload })).status()).toBe(401);

  // Patient session access is also denied.
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill("patient@example.test");
  await page.getByRole("button", { name: "Send code", exact: true }).click();
  await page.getByLabel("Code", { exact: true }).fill("0000");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/appointments$/);
  expect((await page.request.post("/api/admin/appointments/notification/retry", { headers: { origin }, data: payload })).status()).toBe(401);
});

test("shows expired WhatsApp token warning banner to admin only and clears after a newer accepted reply", async ({ page }) => {
  await seedClinic();

  await withDatabase(async (db) => {
    await db.query(
      `INSERT INTO whatsapp_reply_events (sender_hash, message_kind, conversation_state, status, error_code, created_at)
       VALUES ('synthetic_sender_hash', 'buttons', 'MAIN_MENU', 'failed', 'META_190', NOW() - INTERVAL '5 minutes')`,
    );
  });

  // Admin sees the banner on both /admin/workspace and /admin/appointments.
  await signInClinic(page, false);
  const banner = page.getByRole("alert", { name: "WhatsApp access token warning" });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("WhatsApp access token expired");
  await expect(banner).toContainText("WHATSAPP_ACCESS_TOKEN");

  await page.goto(`/admin/appointments?date=${day()}`);
  await expect(banner).toBeVisible();

  // Staff must not see the admin-only token banner.
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await signInClinic(page, true);
  await expect(banner).toHaveCount(0);
  await page.goto(`/admin/appointments?date=${day()}`);
  await expect(banner).toHaveCount(0);

  // A newer accepted WhatsApp reply clears the banner automatically for admin.
  await withDatabase(async (db) => {
    await db.query(
      `INSERT INTO whatsapp_reply_events (sender_hash, message_kind, conversation_state, status, error_code, created_at)
       VALUES ('synthetic_sender_hash', 'buttons', 'MAIN_MENU', 'accepted', NULL, NOW())`,
    );
  });

  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await signInClinic(page, false);
  await expect(banner).toHaveCount(0);
  await page.goto(`/admin/appointments?date=${day()}`);
  await expect(banner).toHaveCount(0);
});
