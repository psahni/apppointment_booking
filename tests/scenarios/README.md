# Test Scenarios Runbook

Start here when testing Nuvortiq Smart Booking. Scenarios are grouped by **execution environment** (`1-local/` → `2-preview/` → `3-diagnostics/`) and prefixed with **execution order + primary role** (`patient-`, `admin-`, `staff-`, `system-`).

You can run any scenario using its command below, or via `/run-scenario <name>` (or `/run-scenario list`).

---

## 0. Automated Baseline (Run First — No External Accounts Needed)

Run these before manual or scenario-based verification. Everything uses synthetic data and isolated embedded PostgreSQL:

| Order | Check | Command | What it verifies |
| :---: | :--- | :--- | :--- |
| **0.1** | Lint, Typecheck & Unit | `pnpm check` | ESLint, strict TypeScript, and unit tests |
| **0.2** | PostgreSQL Integration | `pnpm test:integration` | Migrations, locking, non-overlap constraints, auth, notifications, WhatsApp flows |
| **0.3** | Browser E2E | `pnpm test:e2e` | Full Chromium end-to-end flows across patient, staff, and admin pages |

---

## 1. Local Scenarios (`1-local/` — Isolated Local App + `.env.local` PostgreSQL)

**Preconditions:** Start local PostgreSQL (`pnpm db:local`), apply migrations (`pnpm db:migrate`), ensure admin is bootstrapped and clinic hours are configured.

| Order | Role | Scenario | Command | Focus | Live Meta? |
| :---: | :--- | :--- | :--- | :--- | :---: |
| **1.1** | Patient | [`01-patient-book-appointment`](./1-local/01-patient-book-appointment.md) | `node scripts/scenarios/local-book-appointment.mjs` | Core web patient login, `/book` checkout, and simulated email log | No |
| **1.2** | Admin / All | [`02-admin-multiple-visit-types`](./1-local/02-admin-multiple-visit-types.md) | `node scripts/scenarios/local-multiple-visit-types.mjs` | Admin visit types CRUD, 15-min grid slots, mixed-duration non-overlap, snapshot integrity (#83) | No |
| **1.3** | System | [`03-system-appointment-reminders`](./1-local/03-system-appointment-reminders.md) | `node scripts/scenarios/local-appointment-reminders.mjs` | 24h & 2h reminders, cron dispatch, cancel/reschedule suppression (#82) | No |
| **1.4** | Patient | [`04-patient-whatsapp-phone-auth`](./1-local/04-patient-whatsapp-phone-auth.md) | `node scripts/scenarios/local-whatsapp-phone-auth.mjs` | Home **Book on WhatsApp**, first-time & returning chat booking without email OTP, **Sign in with WhatsApp** QR + webhook, email-less `/book`, admin agenda (#84) | No (signed webhook) |
| **1.5** | Patient | [`05-patient-dynamic-whatsapp-recipient`](./1-local/05-patient-dynamic-whatsapp-recipient.md) | `node scripts/scenarios/local-dynamic-whatsapp-recipient.mjs` | Live dynamic patient WhatsApp confirmation delivery (#71) | **Yes** (Meta allowlisted phone) |

---

## 2. Vercel Preview Scenarios (`2-preview/` — After Deploying `vercel-preview`)

**Preconditions:** Run `pnpm db:migrate:preview`, push to `vercel-preview`, wait for Vercel Preview deployment to turn Ready, and confirm `.local/.neon-preview.env` + `.env.preview` exist locally.

| Order | Role | Scenario | Command | Focus |
| :---: | :--- | :--- | :--- | :--- |
| **2.1** | Patient | [`01-patient-whatsapp-booking`](./2-preview/01-patient-whatsapp-booking.md) | `node scripts/scenarios/preview-whatsapp-booking.mjs` | Logged-out **Book on WhatsApp**, `/login` **Sign in with WhatsApp** QR + cookie + cross-browser rejection + `@whatsapp.local` 403 guard (#84) |
| **2.2** | Patient | [`02-patient-web-booking-whatsapp-notice`](./2-preview/02-patient-web-booking-whatsapp-notice.md) | `node scripts/scenarios/preview-web-booking-whatsapp-notice.mjs` | Maple Demo web booking + WhatsApp confirmation delivery on Preview |
| **2.3** | Patient | [`03-patient-web-self-cancel`](./2-preview/03-patient-web-self-cancel.md) | `node scripts/scenarios/preview-web-patient-self-cancel.mjs` | Patient WhatsApp consent withdrawal + self-cancellation on `/appointments` |
| **2.4** | Admin | [`04-admin-health-and-cancel`](./2-preview/04-admin-health-and-cancel.md) | `node scripts/scenarios/preview-admin-health-and-cancel.mjs` | Admin login, workspace health checks, daily agenda, and clinic cancellation |

---

## 3. Troubleshooting & Manual Diagnostics (`3-diagnostics/` — On Demand)

| Role | Guide | Purpose |
| :--- | :--- | :--- |
| System | [`system-whatsapp-token-and-webhook`](./3-diagnostics/system-whatsapp-token-and-webhook.md) | Read-only check for `WHATSAPP_ACCESS_TOKEN` validity (`META_190` check) and quick curl/node webhook `"Hi"` simulators against `http://localhost:3000` |
