# Scenario: Preview Web Booking + Outbound WhatsApp Notice

- **Name:** `preview-web-booking-whatsapp-notice`
- **Channel:** Web (`/book`) → Outbound WhatsApp & Email confirmations
- **Target:** Vercel Preview + Neon Preview DB (`.local/.neon-preview.env`)

## About
Verifies the full **web patient booking** journey when the patient opts in to WhatsApp updates. The objective is to confirm that a real browser booking commits cleanly on Vercel Preview and immediately triggers post-commit outbound confirmations to both **Meta WhatsApp** (`accepted`) and **Resend Email** (`accepted`), using the permanent WhatsApp System User token without exposing secrets.

## Preconditions
- `vercel-preview` is deployed with `PATIENT_DEMO_MODE=true`, `WHATSAPP_ENABLED=true`, and a valid `WHATSAPP_ACCESS_TOKEN`.
- `.local/.neon-preview.env` has `MIGRATION_DATABASE_URL` pointing to Neon Preview.

## Run
```sh
node scripts/scenarios/preview-web-booking-whatsapp-notice.mjs
```
Optional flags: `--date=YYYY-MM-DD`, `--email=hello@mapleclinic.example`.

## Pass Criteria
- Headless Playwright signs in via Maple Demo (`462839`), books an open future slot with **WhatsApp updates** checked, and reaches confirmation.
- Neon Preview `whatsapp_consents` records `consented = true` and `notifications` records `whatsapp` (`booking_created`) as `accepted` with `error_code: null`.
