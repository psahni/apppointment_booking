# Scenario: Preview Web Patient Consent Withdrawal & Self-Cancel

- **Name:** `preview-web-patient-self-cancel`
- **Channel:** Web (`/book` + `/appointments`)
- **Target:** Vercel Preview + Neon Preview DB (`.local/.neon-preview.env`)

## About
Verifies the patient self-service lifecycle on the web: after booking a future slot with WhatsApp opt-in, the patient visits `/appointments`, withdraws WhatsApp consent, and cancels their own appointment. The objective is to confirm patient ownership boundaries, persistent consent withdrawal (`withdrawn = true`), and clean self-cancellation in PostgreSQL without breaking the booking flow.

## Preconditions
- `vercel-preview` is deployed with `PATIENT_DEMO_MODE=true`.
- `.local/.neon-preview.env` has `MIGRATION_DATABASE_URL` pointing to Neon Preview.

## Run
```sh
node scripts/scenarios/preview-web-patient-self-cancel.mjs
```
Optional flags: `--date=YYYY-MM-DD`, `--email=alex@mapleclinic.example`.

## Pass Criteria
- Patient books a future slot on `/book`, opens `/appointments`, clicks **Withdraw WhatsApp consent**, and completes **Cancel appointment**.
- Neon Preview DB shows `appointments.status = 'cancelled'` and `whatsapp_consents.withdrawn = true`.
