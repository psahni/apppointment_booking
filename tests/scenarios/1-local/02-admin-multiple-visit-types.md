# Scenario: Local Multiple Visit Types & Configurable Durations (#83)

- **Name:** `local-multiple-visit-types`
- **Channel:** Local Admin (`/admin/settings`, `/admin/book`, `/admin/appointments`) & Patient Web (`/book`, `/appointments`) → Simulated Email Preview
- **Target:** Isolated Local Next.js app + Local PostgreSQL (`.env.local`)

## About
Verifies **#83 (Multiple Visit Types & Configurable Appointment Durations)** end-to-end in a real headless browser against local PostgreSQL without modifying `.env.local` or interrupting any running dev server (and restores your original local `visit_types` and cleans up its synthetic bookings when finished):

1. **Admin visit types CRUD:** Signs in as admin at `/admin/settings`, adds `New Consultation` (30 min, `₹500`), `Follow-up` (15 min, `Free (within 7 days)`), and `Minor Procedure` (45 min, `₹1,500`), saves, reloads, and verifies PostgreSQL `visit_types` and `doctor_profile.duration_minutes`.
2. **Dynamic 15-min grid patient web booking (`/book`):** Signs in as a synthetic patient, switches from `New Consultation` (30 min) to `Minor Procedure` (45 min), confirms available slot lengths recalculate dynamically, books a 45-min slot, and verifies the confirmation screen, `/appointments`, and simulated email log (`.local/email-preview.log`) all include `Minor Procedure` and `45 min`.
3. **Mixed-duration receptionist booking (`/admin/book`) & overlap protection:** Signs in as admin/staff on `/admin/book`, switches to `Follow-up` (15 min), verifies the 45-min procedure window is marked unavailable while the adjacent 15-min slot fits cleanly, books it, and verifies both visits appear on `/admin/appointments`.
4. **Historical snapshot integrity & duration-preserving reschedule:** Admin renames `Minor Procedure` → `Surgical Consult`, resizes it to 60 min, and deactivates it; confirms the already-booked appointment still shows `Minor Procedure · 45 min` in `/admin/appointments` and PostgreSQL, and that its **Reschedule** dialog still offers 45-minute slots.

## Preconditions
- Local PostgreSQL running (`pnpm db:local`) with migrations applied (`pnpm db:migrate`), admin bootstrapped, and clinic settings + weekly hours configured.
- `.env.local` has `DATABASE_URL`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PIN`, and `BOOKING_DATA_KEY`.

## Run
```sh
node scripts/scenarios/local-multiple-visit-types.mjs
```
Optional flags: `--date=YYYY-MM-DD`, `--admin-email=...`, `--admin-pin=...`.

## Pass Criteria
- Admin creates and saves multiple visit types with durations and optional display-only fee labels; `doctor_profile.duration_minutes` syncs to the default visit type.
- Patient `/book` dynamically updates available slots on the 15-minute start grid when switching visit types and snapshots `visit_type_id`, `visit_type_name`, and `duration_minutes` on commit; simulated confirmation email contains `Visit type: Minor Procedure.`.
- Receptionist `/admin/book` enforces mixed-duration non-overlap against the booked 45-min procedure.
- Renaming, resizing, and deactivating a visit type never mutates existing appointments or their reschedule duration, and the script restores the clinic's original local visit types cleanly afterward.
