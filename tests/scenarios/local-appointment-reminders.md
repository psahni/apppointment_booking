# Scenario: Local Automated Appointment Reminders (#82)

- **Name:** `local-appointment-reminders`
- **Channel:** Local Web (`/book` & `/appointments`) → Scheduled Cron Dispatcher (`/api/cron/notifications`) → Live Meta WhatsApp (`appointment_reminder`) & Simulated Email Preview
- **Target:** Isolated Local Next.js app + Local PostgreSQL (`.env.local`)

## About
Verifies **#82 (Automated 24h & 2h Appointment Reminders)** end-to-end in a real headless browser against local PostgreSQL, `/api/cron/notifications`, and the live Meta Cloud API using the approved `appointment_reminder` template — without modifying `.env.local` or interrupting any running dev server:

1. **Atomic scheduling on booking:** Books an open future slot (>48h out) on `/book` with WhatsApp updates checked and verifies PostgreSQL atomically queues `reminder_24h` and `reminder_2h` for both `whatsapp` and `email` at exact `starts_at - 24h` and `starts_at - 2h` UTC timestamps.
2. **Cron auth & timing guard:** Verifies `/api/cron/notifications` rejects missing or wrong `Bearer` tokens (`401`) and dispatches `0` reminders before they are due (`200`).
3. **Concurrent live dispatch & idempotency:** Makes `reminder_24h` due, fires two concurrent `POST /api/cron/notifications` sweeps simultaneously to prove `SKIP LOCKED` sends exactly once, verifies Meta accepts `appointment_reminder` (`status = 'accepted'`, real `provider_reference`, `error_code = null`) and logs the 24h reminder email to `.local/email-preview.log`. Repeats for `reminder_2h` and verifies a follow-up sweep sends `0` duplicates.
4. **Lifecycle suppression (consent withdrawal + self-cancel):** Books a second slot, withdraws WhatsApp consent on `/appointments` (verifies pending WhatsApp reminders immediately become `suppressed` / `CONSENT_WITHDRAWN` while email reminders remain `pending`), cancels the appointment (verifies remaining email reminders become `suppressed` / `APPOINTMENT_NO_LONGER_CURRENT`), and confirms `/api/cron/notifications` sends `0` stale reminders.

## Preconditions
- Local PostgreSQL running (`pnpm db:local`) with migrations applied (`pnpm db:migrate`) and clinic settings / weekly hours configured.
- `.env.local` has `WHATSAPP_ENABLED=true`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_API_VERSION`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANGUAGE`, `BOOKING_DATA_KEY`, and an authorized E.164 recipient via `--phone=+...` or `WHATSAPP_TEST_RECIPIENT`.
- Meta has approved the `appointment_reminder` utility template (4 body parameters: lead time, local visit time, timezone, clinic/doctor) in the configured template language (`--template-language=...` or `WHATSAPP_TEMPLATE_LANGUAGE`).

## Run
```sh
node scripts/scenarios/local-appointment-reminders.mjs
```
Optional flags: `--phone=+91...`, `--date=YYYY-MM-DD`, `--template=appointment_reminder`, `--reminder-language=en`, `--template-language=en_US`.

## Pass Criteria
- `/api/cron/notifications` enforces `CRON_SECRET` (`401` unauthorized) and never sends future reminders early.
- Concurrent sweeps send `reminder_24h` once (no double-send); both `reminder_24h` and `reminder_2h` WhatsApp rows end `accepted` by Meta with non-null `provider_reference` and `error_code = null`, and both simulated reminder emails appear in `.local/email-preview.log`.
- Consent withdrawal and patient self-cancellation suppress all pending reminders so zero stale reminders are ever sent.
