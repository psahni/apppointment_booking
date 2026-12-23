# Test Scenarios Runbook

Start here when testing Nuvortiq Smart Booking. Scenarios are grouped by **environment** and listed in the **recommended execution order**.

You can run any scenario manually using its command below, or via `/run-scenario <name>` (or `/run-scenario list`).

---

## 0. Automated Baseline (Run First — No External Accounts Needed)

Run these before manual or scenario-based verification. Everything uses synthetic data and isolated embedded PostgreSQL:

| Order | Check | Command | What it verifies |
| :---: | :--- | :--- | :--- |
| **0.1** | Lint, Typecheck & Unit | `pnpm check` | ESLint, strict TypeScript, and unit tests |
| **0.2** | PostgreSQL Integration | `pnpm test:integration` | Migrations, locking, non-overlap constraints, auth, notifications, WhatsApp flows |
| **0.3** | Browser E2E | `pnpm test:e2e` | Full Chromium end-to-end flows across patient, staff, and admin pages |

---

## 1. Local Scenarios (Isolated Local App + `.env.local` PostgreSQL)

**Preconditions:** Start local PostgreSQL (`pnpm db:local`), apply migrations (`pnpm db:migrate`), ensure admin is bootstrapped and clinic hours are configured.

Run in this order:

| Order | Scenario | Command | Focus | Live Meta Required? |
| :---: | :--- | :--- | :--- | :---: |
| **1.1** | [`local-book-appointment`](./local-book-appointment.md) | `node scripts/scenarios/local-book-appointment.mjs` | Core web patient login, `/book` checkout, and simulated email log | No |
| **1.2** | [`local-multiple-visit-types`](./local-multiple-visit-types.md) | `node scripts/scenarios/local-multiple-visit-types.mjs` | Admin visit types CRUD, 15-min grid slots, mixed-duration non-overlap, snapshot integrity (#83) | No |
| **1.3** | [`local-appointment-reminders`](./local-appointment-reminders.md) | `node scripts/scenarios/local-appointment-reminders.mjs` | 24h & 2h reminders, cron dispatch, cancel/reschedule suppression (#82) | No |
| **1.4** | [`local-whatsapp-phone-auth`](./local-whatsapp-phone-auth.md) | `node scripts/scenarios/local-whatsapp-phone-auth.mjs` | Home **Book on WhatsApp**, first-time & returning chat booking without email OTP, **Sign in with WhatsApp** QR + webhook, email-less `/book`, admin agenda (#84) | No (signed webhook) |
| **1.5** | [`local-dynamic-whatsapp-recipient`](./local-dynamic-whatsapp-recipient.md) | `node scripts/scenarios/local-dynamic-whatsapp-recipient.mjs` | Live dynamic patient WhatsApp confirmation delivery (#71) | **Yes** (Meta allowlisted phone) |

---

## 2. Vercel Preview Scenarios (After Deploying `vercel-preview`)

**Preconditions:** Run `pnpm db:migrate:preview`, push to `vercel-preview`, wait for Vercel Preview deployment to turn Ready, and confirm `.local/.neon-preview.env` + `.env.preview` exist locally.

Run in this order:

| Order | Scenario | Command | Focus |
| :---: | :--- | :--- | :--- |
| **2.1** | [`preview-whatsapp-booking`](./preview-whatsapp-booking.md) | `node scripts/scenarios/preview-whatsapp-booking.mjs` | Logged-out **Book on WhatsApp**, `/login` **Sign in with WhatsApp** QR + cookie + cross-browser rejection + `@whatsapp.local` 403 guard (#84) |
| **2.2** | [`preview-web-booking-whatsapp-notice`](./preview-web-booking-whatsapp-notice.md) | `node scripts/scenarios/preview-web-booking-whatsapp-notice.mjs` | Maple Demo web booking + WhatsApp confirmation delivery on Preview |
| **2.3** | [`preview-web-patient-self-cancel`](./preview-web-patient-self-cancel.md) | `node scripts/scenarios/preview-web-patient-self-cancel.mjs` | Patient WhatsApp consent withdrawal + self-cancellation on `/appointments` |
| **2.4** | [`preview-admin-health-and-cancel`](./preview-admin-health-and-cancel.md) | `node scripts/scenarios/preview-admin-health-and-cancel.mjs` | Admin login, workspace health checks, daily agenda, and clinic cancellation |

---

## 3. Troubleshooting & Manual Diagnostics (On Demand)

| Guide | Purpose |
| :--- | :--- |
| [`local_testing_whatsapp`](./local_testing_whatsapp.md) | Read-only check for `WHATSAPP_ACCESS_TOKEN` validity (`META_190` check) and quick curl/node webhook `"Hi"` simulators against `http://localhost:3000` |
