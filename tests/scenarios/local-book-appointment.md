# Scenario: Local Book Appointment

- **Name:** `local-book-appointment`
- **Channel:** Local Web (`http://localhost:3000/book`)
- **Target:** Local `pnpm dev` + Local PostgreSQL (`.env.local`)

## About
Verifies the normal web appointment booking journey locally: patient sign-in, slot selection, booking confirmation, and post-commit notification handling (including simulated email logging to `.local/email-preview.log` when `LOCAL_AUTH_EMAIL_PREVIEW=true`).

## Preconditions
- Local PostgreSQL running (`pnpm db:local`) and app running (`pnpm dev` on `http://localhost:3000`).
- `.env.local` has `LOCAL_AUTH_EMAIL_PREVIEW=true`.

## Run
```sh
node scripts/scenarios/local-book-appointment.mjs
```
Optional flags: `--email=local-test@example.test`, `--date=YYYY-MM-DD`.

## Pass Criteria
- Headless Playwright signs in and books an open future slot on `/book`.
- `.local/email-preview.log` receives the simulated booking confirmation email (`appointment_email_simulated`).
- Local PostgreSQL `notifications` records `email` (`booking_created`) with `status = 'suppressed'` (`LOCAL_EMAIL_PREVIEW`).
