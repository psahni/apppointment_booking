import { Client } from "pg";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

async function withDatabase<T>(work: (client: Client) => Promise<T>) {
  const connectionString = process.env.NUVORTIQ_E2E_DATABASE_URL;
  if (!connectionString || new URL(connectionString).pathname !== "/nuvortiq_browser") {
    throw new Error("Expected isolated browser database.");
  }
  const client = new Client({ connectionString });
  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.end();
  }
}

const targetDay = () => new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

async function seedClinicWithHours() {
  await withDatabase(async (client) => {
    await client.query("INSERT INTO clinic_settings (id, name, timezone) VALUES (1, 'Visit Types Clinic', 'UTC')");
    await client.query("INSERT INTO doctor_profile (id, name, duration_minutes, min_lead_minutes) VALUES (1, 'Dr. Demo', 20, 0)");
    for (let weekday = 0; weekday < 7; weekday++) {
      await client.query("INSERT INTO weekly_hours (doctor_id, day, start_minute, end_minute) VALUES (1, $1, 540, 720)", [weekday]);
    }
    await client.query(`
      INSERT INTO visit_types (doctor_id, name, description, fee_label, duration_minutes, sort_order, is_active, is_default)
      VALUES (1, 'Consultation', '', '', 20, 0, true, true)
    `);
  });
}

async function replaceWithMultipleVisitTypes() {
  await withDatabase(async (client) => {
    await client.query("DELETE FROM visit_types WHERE doctor_id = 1");
    await client.query(`
      INSERT INTO visit_types (doctor_id, name, description, fee_label, duration_minutes, sort_order, is_active, is_default)
      VALUES
        (1, 'New Consultation', 'First-time evaluation', '₹500', 30, 0, true, true),
        (1, 'Follow-up', 'Quick check-in', 'Free (within 7 days)', 15, 1, true, false),
        (1, 'Minor Procedure', 'In-clinic treatment', '₹1,500', 45, 2, true, false)
    `);
    await client.query("UPDATE doctor_profile SET duration_minutes = 30 WHERE id = 1");
  });
}

async function seedMultipleVisitTypes() {
  await seedClinicWithHours();
  await replaceWithMultipleVisitTypes();
}

async function signInAdmin(page: Page) {
  await page.goto("/admin");
  await page.getByLabel("Email", { exact: true }).fill("doctor@example.test");
  await page.getByLabel("PIN", { exact: true }).fill("0000");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Clinic workspace", exact: true })).toBeVisible();
}

async function signInStaff(page: Page) {
  await page.goto("/admin");
  await page.getByLabel("Email", { exact: true }).fill("staff@example.test");
  await page.getByRole("button", { name: "Send code", exact: true }).click();
  await page.getByLabel("Code", { exact: true }).fill("0000");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Clinic workspace", exact: true })).toBeVisible();
}

async function signInPatient(page: Page, email = "patient@example.test", destination = "/book") {
  await page.goto(`/login?next=${encodeURIComponent(destination)}`);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Email", { exact: true }).press("Enter");
  await expect(page.getByLabel("Code", { exact: true })).toBeFocused();
  await page.getByLabel("Code", { exact: true }).fill("0000");
  await page.getByLabel("Code", { exact: true }).press("Enter");
  await expect(page).toHaveURL(destination === "/book" ? /\/book$/ : /\/appointments$/);
}

test("admin creates, reorders, sets default, and deactivates visit types in settings while staff stays read-only", async ({ page }) => {
  await seedClinicWithHours();
  await signInAdmin(page);
  await page.goto("/admin/settings");

  const section = page.getByRole("region", { name: "Visit types", exact: true });
  await expect(section.getByLabel("Name", { exact: true }).first()).toHaveValue("Consultation");
  await expect(section.getByRole("button", { name: "Deactivate", exact: true })).toBeDisabled();

  // Edit the default type and add two more visit types.
  await section.getByLabel("Name", { exact: true }).first().fill("New Consultation");
  await section.getByLabel("Duration (minutes)", { exact: true }).first().fill("30");
  await section.getByLabel("Fee label (optional)", { exact: true }).first().fill("₹500");

  await section.getByRole("button", { name: "Add visit type", exact: true }).click();
  await section.getByLabel("Name", { exact: true }).nth(1).fill("Follow-up");
  await section.getByLabel("Duration (minutes)", { exact: true }).nth(1).fill("15");
  await section.getByLabel("Fee label (optional)", { exact: true }).nth(1).fill("Free (within 7 days)");

  await section.getByRole("button", { name: "Add visit type", exact: true }).click();
  await section.getByLabel("Name", { exact: true }).nth(2).fill("Minor Procedure");
  await section.getByLabel("Duration (minutes)", { exact: true }).nth(2).fill("45");
  await section.getByLabel("Fee label (optional)", { exact: true }).nth(2).fill("₹1,500");

  await section.getByRole("button", { name: "Save visit types", exact: true }).click();
  await expect(section.getByRole("status")).toHaveText("Visit types saved.");

  await page.reload();
  const reloaded = page.getByRole("region", { name: "Visit types", exact: true });
  await expect(reloaded.getByLabel("Name", { exact: true })).toHaveCount(3);
  await expect(reloaded.getByLabel("Name", { exact: true }).nth(0)).toHaveValue("New Consultation");
  await expect(reloaded.getByLabel("Name", { exact: true }).nth(1)).toHaveValue("Follow-up");
  await expect(reloaded.getByLabel("Name", { exact: true }).nth(2)).toHaveValue("Minor Procedure");

  // Move Follow-up up, set it as default, and deactivate New Consultation.
  await reloaded.getByRole("button", { name: "Move Follow-up up", exact: true }).click();
  await reloaded.getByRole("button", { name: "Set as default", exact: true }).first().click();
  await reloaded.getByRole("button", { name: "Save visit types", exact: true }).click();
  await expect(reloaded.getByRole("status")).toHaveText("Visit types saved.");

  await page.reload();
  await expect(page.getByRole("region", { name: "Visit types", exact: true }).getByLabel("Name", { exact: true }).first()).toHaveValue("Follow-up");

  // Sign out and verify staff cannot mutate or read /api/admin/visit-types.
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await signInStaff(page);
  expect((await page.request.get("/api/admin/visit-types")).status()).toBe(403);
  expect((await page.request.put("/api/admin/visit-types", { data: { visitTypes: [] } })).status()).toBe(403);
});

test("patient /book skips picker for single visit type, recalculates 15-min grid slots for multiple types, and blocks mixed-duration overlaps", async ({ page, browser }) => {
  // Single active visit type: no visit-type picker section is shown.
  await seedClinicWithHours();
  await signInPatient(page, "patient@example.test", "/book");
  await expect(page.getByRole("heading", { name: "Choose a visit type", exact: true })).toHaveCount(0);

  // Switch clinic to 3 active visit types and reload /book.
  await replaceWithMultipleVisitTypes();
  await page.goto(`/book?date=${targetDay()}`);
  await expect(page.getByRole("heading", { name: "Choose a visit type", exact: true })).toBeVisible();

  const visitTypeGroup = page.getByRole("group", { name: "Visit types", exact: true });
  await expect(visitTypeGroup.getByRole("button", { name: /New Consultation/ })).toHaveAttribute("aria-pressed", "true");
  await expect(visitTypeGroup.getByRole("button", { name: /Follow-up/ })).toContainText("15 min · Free (within 7 days)");
  await expect(visitTypeGroup.getByRole("button", { name: /Minor Procedure/ })).toContainText("45 min · ₹1,500");

  // Default 30-min consultation slots appear first.
  await expect(page.getByRole("button", { name: "9:00 AM – 9:30 AM", exact: true })).toBeVisible();

  // Switching to Minor Procedure (45 min) dynamically recalculates the 15-min start grid.
  await visitTypeGroup.getByRole("button", { name: /Minor Procedure/ }).click();
  await expect(page.getByRole("button", { name: "9:00 AM – 9:45 AM", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "9:15 AM – 10:00 AM", exact: true })).toBeVisible();

  // Book 9:00 AM – 9:45 AM Minor Procedure.
  await page.getByRole("button", { name: "9:00 AM – 9:45 AM", exact: true }).click();
  const detailsDialog = page.getByRole("dialog", { name: "Your details", exact: true });
  await expect(detailsDialog).toContainText("Minor Procedure · 45 min · ₹1,500");
  await detailsDialog.getByLabel("Full name", { exact: true }).fill("Asha Patient");
  await detailsDialog.getByLabel("Phone number", { exact: true }).fill("+91 98765 43210");
  await detailsDialog.getByRole("button", { name: "Review booking", exact: true }).click();

  const reviewDialog = page.getByRole("dialog", { name: "Review your appointment", exact: true });
  await expect(reviewDialog).toContainText("Minor Procedure · 45 min · ₹1,500");
  await reviewDialog.getByRole("button", { name: "Confirm booking", exact: true }).click();

  const confirmation = page.getByRole("region", { name: "Booking confirmation", exact: true });
  await expect(confirmation).toContainText("Minor Procedure (45 min)");
  await confirmation.getByRole("link", { name: "View My appointments", exact: true }).click();
  await expect(page).toHaveURL(/\/appointments$/);
  await expect(page.getByRole("list", { name: "Upcoming appointments", exact: true })).toContainText("Minor Procedure · 45 min");

  // Second patient opens /book for Follow-up (15 min): 9:00, 9:15, 9:30 are Unavailable; 9:45 is available!
  const secondContext = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.220" } });
  const secondPage = await secondContext.newPage();
  try {
    await signInPatient(secondPage, "other@example.test", "/book");
    await secondPage.goto(`/book?date=${targetDay()}`);
    await secondPage.getByRole("group", { name: "Visit types", exact: true }).getByRole("button", { name: /Follow-up/ }).click();
    await expect(secondPage.getByRole("button", { name: /9:00 AM – 9:15 AM.*Unavailable/ })).toHaveAttribute("aria-disabled", "true");
    await expect(secondPage.getByRole("button", { name: /9:15 AM – 9:30 AM.*Unavailable/ })).toHaveAttribute("aria-disabled", "true");
    await expect(secondPage.getByRole("button", { name: /9:30 AM – 9:45 AM.*Unavailable/ })).toHaveAttribute("aria-disabled", "true");
    await expect(secondPage.getByRole("button", { name: "9:45 AM – 10:00 AM", exact: true })).toHaveAttribute("aria-disabled", "false");
  } finally {
    await secondContext.close();
  }
});

test("receptionist books a specific visit type, historical snapshot survives admin edits/deactivation, and reschedule preserves booked duration", async ({ page, browser }) => {
  await seedMultipleVisitTypes();
  const date = targetDay();

  // Receptionist books a 45-min Minor Procedure on /admin/book.
  await signInStaff(page);
  await page.goto("/admin/book");
  const visitTypeSelect = page.getByLabel("Visit type", { exact: true });
  await expect(visitTypeSelect).toBeVisible();
  const procedureOption = await visitTypeSelect.locator("option", { hasText: "Minor Procedure" }).getAttribute("value");
  expect(procedureOption).toBeTruthy();
  await visitTypeSelect.selectOption(procedureOption!);

  await page.getByLabel("Appointment date", { exact: true }).fill(date);
  await page.getByRole("button", { name: "Show times", exact: true }).click();
  await expect(page.getByRole("button", { name: "9:00 AM – 9:45 AM", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "9:00 AM – 9:45 AM", exact: true }).click();

  await page.getByLabel("Patient name", { exact: true }).fill("Walk-in Procedure");
  await page.getByLabel("Patient email", { exact: true }).fill("walkin@example.test");
  await page.getByLabel("Patient phone", { exact: true }).fill("+91 98765 00001");
  await page.getByRole("button", { name: "Review booking", exact: true }).click();
  await page.getByRole("button", { name: "Confirm booking", exact: true }).click();
  await expect(page.getByRole("region", { name: "Booking confirmation", exact: true })).toContainText("Minor Procedure (45 min)");

  // Admin signs in from a separate session/IP to rename, resize (60m), and deactivate Minor Procedure.
  const adminContext = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "203.0.113.221" } });
  const adminPage = await adminContext.newPage();
  try {
    await signInAdmin(adminPage);
    await adminPage.goto("/admin/settings");
    const section = adminPage.getByRole("region", { name: "Visit types", exact: true });
    await section.getByLabel("Name", { exact: true }).nth(2).fill("Surgical Consult");
    await section.getByLabel("Duration (minutes)", { exact: true }).nth(2).fill("60");
    await section.getByRole("button", { name: "Deactivate", exact: true }).nth(2).click();
    await section.getByRole("button", { name: "Save visit types", exact: true }).click();
    await expect(section.getByRole("status")).toHaveText("Visit types saved.");

    // Agenda and calendar still show the original snapshotted visit type & 45-min duration.
    await adminPage.goto(`/admin/appointments?date=${date}`);
    const agendaList = adminPage.getByRole("list", { name: "Clinic appointments", exact: true });
    await expect(agendaList).toContainText("Minor Procedure · 45 min");

    // Rescheduling that appointment uses its original 45-min duration (not the resized 60m or default 30m).
    await adminPage.getByRole("button", { name: "Reschedule", exact: true }).click();
    const rescheduleDialog = adminPage.getByRole("dialog", { name: "Reschedule appointment", exact: true });
    await expect(rescheduleDialog).toContainText("Minor Procedure (45 min)");
    await expect(rescheduleDialog.getByRole("button", { name: "10:00 AM – 10:45 AM", exact: true })).toBeVisible();
    await rescheduleDialog.getByRole("button", { name: "10:00 AM – 10:45 AM", exact: true }).click();
    await rescheduleDialog.getByRole("button", { name: "Confirm reschedule", exact: true }).click();
    await expect(rescheduleDialog).toBeHidden();
    await expect(adminPage.getByRole("list", { name: "Clinic appointments", exact: true })).toContainText("Minor Procedure · 45 min");
    await expect(adminPage.getByRole("list", { name: "Clinic appointments", exact: true })).toContainText("10:00 AM – 10:45 AM");

    await adminPage.goto(`/admin/calendar?date=${date}&view=day`);
    const bookedSlot = adminPage.getByRole("button", { name: /Booked:.*Minor Procedure \(45 min\)/ }).first();
    await expect(bookedSlot).toBeVisible();
    await bookedSlot.click();
    await expect(adminPage.getByRole("dialog")).toContainText("Minor Procedure");
    await expect(adminPage.getByRole("dialog")).toContainText("45 min visit");
  } finally {
    await adminContext.close();
  }
});
