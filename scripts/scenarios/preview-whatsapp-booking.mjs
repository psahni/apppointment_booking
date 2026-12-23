import { chromium } from "@playwright/test";
import { PREVIEW_URL, withNeonPreviewDb } from "./_preview-helpers.mjs";

async function main() {
  const browser = await chromium.launch({ headless: true });
  const startedAt = new Date(Date.now() - 5_000);

  try {
    // 1. Logged-out home page renders Book on WhatsApp (?text=book) with WhatsApp SVG icon.
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${PREVIEW_URL}/`, { waitUntil: "networkidle" });
    const homeWaLink = page.getByRole("link", { name: /Book on WhatsApp/i });
    await homeWaLink.waitFor({ state: "visible", timeout: 15_000 });
    const homeHref = await homeWaLink.getAttribute("href");
    if (!/^https:\/\/wa\.me\/\d+\?text=book$/.test(homeHref ?? "")) {
      throw new Error(`Unexpected Preview home Book on WhatsApp link: ${homeHref}`);
    }

    // 2. /login?next=/book renders Sign in to book, Book directly on WhatsApp, and Sign in with WhatsApp.
    await page.goto(`${PREVIEW_URL}/login?next=${encodeURIComponent("/book")}`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Sign in to book", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
    const loginDirectWa = page.getByRole("link", { name: "Book directly on WhatsApp", exact: true });
    await loginDirectWa.waitFor({ state: "visible", timeout: 10_000 });

    const waButton = page.getByRole("button", { name: "Sign in with WhatsApp", exact: true });
    await waButton.waitFor({ state: "visible", timeout: 10_000 });
    await waButton.click();

    const openWaLink = page.getByRole("link", { name: /Open WhatsApp/i });
    await openWaLink.waitFor({ state: "visible", timeout: 15_000 });
    const loginHref = await openWaLink.getAttribute("href");
    const match = loginHref?.match(/^https:\/\/wa\.me\/(\d+)\?text=LOGIN%20([A-Z2-9]{8})$/);
    if (!match) throw new Error(`Unexpected Preview WhatsApp login link: ${loginHref}`);

    const qrCount = await page.locator('[aria-label="WhatsApp sign-in QR code"] svg').count();
    if (qrCount !== 1) throw new Error(`Expected 1 QR SVG on Preview /login, found ${qrCount}`);

    // 3. Originating browser holds HttpOnly cookie and polls "pending"; foreign browser gets "expired".
    const cookies = await context.cookies();
    const challengeCookie = cookies.find((c) => c.name === "nuvortiq-wa-login");
    if (!challengeCookie || !challengeCookie.httpOnly) {
      throw new Error("Expected HttpOnly nuvortiq-wa-login cookie on originating browser.");
    }

    const ownPoll = await page.evaluate(async () => {
      const r = await fetch("/api/auth/patient/whatsapp/poll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: "{}",
      });
      return { status: r.status, body: await r.json() };
    });
    if (ownPoll.status !== 200 || ownPoll.body?.status !== "pending") {
      throw new Error(`Expected originating browser poll=pending, got ${JSON.stringify(ownPoll)}`);
    }

    const foreignContext = await browser.newContext();
    try {
      const foreignPage = await foreignContext.newPage();
      await foreignPage.goto(`${PREVIEW_URL}/login`, { waitUntil: "networkidle" });
      const foreignPoll = await foreignPage.evaluate(async () => {
        const r = await fetch("/api/auth/patient/whatsapp/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: "{}",
        });
        return { status: r.status, body: await r.json() };
      });
      if (foreignPoll.status !== 200 || foreignPoll.body?.status !== "expired") {
        throw new Error(`Expected foreign browser poll=expired, got ${JSON.stringify(foreignPoll)}`);
      }

      // 4. Verify internal @whatsapp.local placeholder is blocked on email OTP.
      const blockedOtp = await foreignPage.evaluate(async () => {
        const r = await fetch("/api/auth/patient/email-otp/send-verification-otp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ email: "wa-1234567890abcdef1234567890abcdef@whatsapp.local", type: "sign-in" }),
        });
        return r.status;
      });
      if (blockedOtp !== 403) {
        throw new Error(`Expected 403 for @whatsapp.local email OTP, got ${blockedOtp}`);
      }
    } finally {
      await foreignContext.close();
    }

    // 5. Verify Neon Preview recorded the hashed pending challenge and clean it up cleanly.
    const dbCheck = await withNeonPreviewDb(async (db) => {
      const pending = await db.query(
        `SELECT id, status, code_hash FROM whatsapp_login_challenges
         WHERE status = 'pending' AND created_at >= $1
         ORDER BY created_at DESC LIMIT 1`,
        [startedAt],
      );
      if (!pending.rows.length) throw new Error("Expected pending challenge row in Neon Preview DB.");
      if (pending.rows[0].code_hash.includes(match[2])) {
        throw new Error("Expected code_hash to be HMAC-hashed, never plaintext.");
      }
      await db.query("DELETE FROM whatsapp_login_challenges WHERE id = $1", [pending.rows[0].id]);
      return { verifiedChallengeId: pending.rows[0].id };
    });

    console.log(JSON.stringify({
      scenario: "preview-whatsapp-booking",
      status: "PASS",
      previewUrl: PREVIEW_URL,
      ...dbCheck,
      verifiedChecks: [
        "home_book_on_whatsapp_visible_logged_out",
        "login_sign_in_to_book_and_direct_whatsapp_link",
        "whatsapp_start_dynamic_code_qr_and_httponly_cookie",
        "originating_browser_pending_and_foreign_browser_rejected",
        "internal_whatsapp_placeholder_blocked_403",
        "neon_preview_hashed_challenge_verified_and_cleaned_up",
      ],
    }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
