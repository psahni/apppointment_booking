# Scenario: Local Dynamic WhatsApp Recipient (#71)

- **Name:** `local-dynamic-whatsapp-recipient`
- **Channel:** Local Web (`/book`) → Dynamic Outbound WhatsApp (`WHATSAPP_PHONE_NUMBER_ID`)
- **Target:** Local Next.js app + Local PostgreSQL (`.env.local`)

## About
Verifies **#71 (Dynamic Patient WhatsApp Recipients)** end-to-end in a real headless browser against local PostgreSQL and Meta Cloud API without modifying `.env.local`:

1. **Live dynamic UI copy:** Confirms `/book` shows the live country-code hint and `"Consent given"` (not `"test recipient only"`) when `WHATSAPP_TEST_RECIPIENT` is blank.
2. **Valid E.164 dynamic delivery:** Signs in as a synthetic patient, enters an authorized E.164 phone number (`--phone`, or defaults to your registered `WHATSAPP_TEST_RECIPIENT` from `.env.local` while the server itself runs with `WHATSAPP_TEST_RECIPIENT=""`), opts into WhatsApp notifications, confirms the booking, and verifies Meta accepts the dynamic send (`status = 'accepted'`).
3. **Non-E.164 resilience:** Signs in as a second synthetic patient, enters a phone number without a country code (`9876543210`), opts into WhatsApp notifications, confirms the booking, and verifies the appointment stays `confirmed` while WhatsApp is safely marked `failed` (`INVALID_WHATSAPP_RECIPIENT`) without calling Meta.

## Preconditions
- Local PostgreSQL running (`pnpm db:local`) with clinic settings & weekly hours configured.
- `.env.local` has `LOCAL_AUTH_EMAIL_PREVIEW=true`, `WHATSAPP_ENABLED=true`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_API_VERSION`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANGUAGE`, and `BOOKING_DATA_KEY`.
- If `.env.local` still has `WHATSAPP_TEST_RECIPIENT` set, the script automatically spawns an isolated temporary local Next.js server with `WHATSAPP_TEST_RECIPIENT=""` (leaving `.env.local` and any running `localhost:3000` dev server untouched).

## Run
```sh
node scripts/scenarios/local-dynamic-whatsapp-recipient.mjs
```
Optional flags: `--phone=+91...`, `--date=YYYY-MM-DD`, `--url=http://localhost:3000`, `--spawn-dynamic`.

## Pass Criteria
- `/book` details dialog shows the country-code guidance and the review dialog shows `"WhatsApp notifications: Consent given"` (without `"test recipient only"`).
- Valid E.164 booking commits in local PostgreSQL with `whatsapp_consents.consented = true` and `notifications` (`whatsapp` / `booking_created`) marked `accepted` with a Meta `provider_reference` and `error_code = null`.
- Non-E.164 (`9876543210`) booking commits with `appointments.status = 'confirmed'` and `notifications` (`whatsapp` / `booking_created`) marked `failed` with `error_code = 'INVALID_WHATSAPP_RECIPIENT'` and `provider_reference = null`.
