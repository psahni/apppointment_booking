# Scenario: Preview Admin Health Check & Doctor Cancellation

- **Name:** `preview-admin-health-and-cancel`
- **Channel:** Web (`/admin` → `/admin/workspace` & `/admin/appointments`)
- **Target:** Vercel Preview + Neon Preview DB (`.local/.neon-preview.env`)

## About
Verifies the doctor/admin web workspace on Vercel Preview: admin PIN sign-in works cleanly, neither `/admin/workspace` nor `/admin/appointments` shows the expired WhatsApp access-token warning banner, and cancelling a future confirmed appointment from the clinic agenda commits cleanly and queues post-commit cancellation notices (without letting any provider error roll back the cancellation).

## Preconditions
- `vercel-preview` is deployed with a valid `WHATSAPP_ACCESS_TOKEN`.
- `.env.preview` contains `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PIN` (or pass `PREVIEW_ADMIN_EMAIL` / `PREVIEW_ADMIN_PIN`).
- `.local/.neon-preview.env` has `MIGRATION_DATABASE_URL` pointing to Neon Preview.

## Run
```sh
node scripts/scenarios/preview-admin-health-and-cancel.mjs
```
Optional flags: `--check-only=true` (verifies admin sign-in + token-banner absence without cancelling any appointment).

## Pass Criteria
- Admin signs in at `/admin` and loads `/admin/workspace` and `/admin/appointments` with **no** WhatsApp token-expiry warning banner.
- Unless `--check-only=true`, cancels a future confirmed appointment with a short nonclinical reason and confirms `appointments.status = 'cancelled'` + cancellation notification row(s) in Neon Preview.
