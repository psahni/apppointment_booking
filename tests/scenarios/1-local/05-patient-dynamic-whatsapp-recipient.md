# Scenario: Local Dynamic WhatsApp Recipient (#71)

- **Name:** `local-dynamic-whatsapp-recipient`
- **Channel:** Local Web (`/book`) → Dynamic Outbound WhatsApp (`WHATSAPP_PHONE_NUMBER_ID`)
- **Target:** Local Next.js app + Local PostgreSQL (`.env.local`)

## About
Verifies **#71 (Dynamic Patient WhatsApp Recipients)** end-to-end in a real headless browser against local PostgreSQL and Meta Cloud API without modifying `.env.local`:

1. **Live dynamic UI copy:** Confirms `/book` shows the live country-code hint and `"Consent given"` (not `"test recipient only"`) when `WHATSAPP_TEST_RECIPIENT` is blank.
2. **Upfront E.164 validation:** Enters a phone number without a country code (`9876543210`) with WhatsApp notifications checked and verifies `/book` blocks proceeding with the inline country-code error message.
3. **Valid E.164 dynamic delivery:** Enters an authorized E.164 phone number (`--phone`, or defaults to your registered `WHATSAPP_TEST_RECIPIENT` from `.env.local` while the server runs with `WHATSAPP_TEST_RECIPIENT=""`), confirms the booking, and verifies Meta accepts the dynamic send (`status = 'accepted'`).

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
- `/book` details dialog shows the country-code guidance and blocks non-E.164 input (`9876543210`) with `"Include your country code..."` when WhatsApp notifications are checked.
- Review dialog shows `"WhatsApp notifications: Consent given"` (without `"test recipient only"`).
- Valid E.164 booking commits in local PostgreSQL with `whatsapp_consents.consented = true` and `notifications` (`whatsapp` / `booking_created`) marked `accepted` with a Meta `provider_reference` and `error_code = null`.
