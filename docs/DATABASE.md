# Nuvortiq Smart Booking — MVP Database

**Status:** Auth, clinic settings, availability, shared booking and WhatsApp conversational booking persistence are implemented on the current review branch.

Use **PostgreSQL**, **Drizzle ORM** and **Drizzle Kit** for one clinic, one branch and one doctor. PostgreSQL is the booking source of truth. No tenant or branch tables are needed.

## Essential tables

| Table | Purpose |
| --- | --- |
| Auth tables | Patient/staff identities, sessions and email-code verification, managed through Better Auth. Password login is disabled; standard library account fields remain unused. |
| `clinic_settings` | One clinic's name, contact details and timezone. |
| `staff_access` | Auth user, role (`admin` or `staff`), active status, protected admin PIN hash, failed attempts and lock expiry. One admin only. |
| `doctor_profile` | One doctor's name, appointment duration, buffers and booking limits. |
| `weekly_hours`, `day_overrides` | Normal weekly hours; a clinic-local date's holiday or replacement special hours. |
| `appointments` | Explicit patient link or staff creator, encrypted contacts, UTC times and booked timezone/duration/buffer snapshots. Cancellation retains history and clears the reservation link. Doctor cancellation also saves the staff actor/time, short nonclinical reason, rebooking instruction and whether original time was blocked. |
| `booking_audit`, `booking_requests` | Creation/cancellation audit and actor-scoped confirmation receipts for safe retries within 24 hours; expired keys cannot be reused. |
| `reservations` | UTC occupancy with PostgreSQL non-overlap protection. Manual breaks and confirmed appointment occupancy, including buffers. |
| Calendar connection/projection tables | Encrypted credentials, event IDs and sync status. |
| `outbox_jobs`, `notifications` | Saved integration work, notice status, retries and provider message IDs. |

Migration `0004_shared_booking.sql` adds booking records and preserves the existing occupancy exclusion constraint. `0005_patient_cancellation.sql` permits cancellation audit events without changing existing data or occupancy constraints. Contacts use AES-256-GCM with a dedicated `BOOKING_DATA_KEY`; retain the key securely for restoration. Admin PINs remain salted, protected hashes; repeated bootstrap preserves the current PIN.

`0006_doctor_cancellation.sql` adds nullable doctor cancellation metadata and a consistency constraint, preserving existing patient cancellations and confirmation receipts. Reasons/instructions are short nonclinical text for authorized admin use, not medical records. Blocking converts only the cancelled appointment's detached reservation to a manual block with its original UTC buffers. The saved block flag records the cancellation decision; later removal through Availability does not recreate a block on retry.

## Important rules

- **Patient access:** Link self-service bookings to the signed-in patient account. Staff bookings may remain unlinked; do not infer ownership from a matching name or phone. A patient session never grants admin access.
- **Staff access:** Only the doctor/admin creates staff accounts and assigns permissions. Enforce these on the server.
- **No double booking:** Lock the doctor's schedule and enforce a database overlap constraint for appointments and blocks.
- **Save together:** Commit booking/cancellation, occupancy, audit and any integration jobs in one transaction. Duplicate retries return the existing result within the retry window.
- **Cancellation:** Release appointment occupancy; block the original time if the doctor is unavailable. Queue the cancellation email and retain the optional suggestion. A suggestion is not a reservation.
- **Time:** Store appointment instants in UTC and retain booked duration/buffer snapshots. Failed reschedules preserve the original booking.

Statuses: **confirmed, cancelled, completed, no_show**. Collect patient email for automatic notices; keep clinical records out of scope. Patient accounts are separate from admin/staff access. Local test code `0000` is configuration-gated, never a stored production PIN.

Before launch, test account ownership, both login flows, permissions, concurrent bookings, notice retries and migration replay against real PostgreSQL. Agree on retention and verify backup restoration. See [ARCHITECTURE.md](ARCHITECTURE.md).

Migration `0007` adds nullable patient cancellation timestamp/late classification, saved atomically with release and audit. Less than two hours is late; exactly two hours is on time. Existing history is not backfilled. A consistency constraint enforces paired values, patient ownership, cancelled status and the two-hour boundary; the occupancy exclusion constraint is unchanged.

Migration `0008_whatsapp_phase_one.sql` adds WhatsApp consent and notification records. Migration `0017_shared_notifications.sql` consolidates email and WhatsApp jobs in the single `notifications` table, keyed by appointment, event and channel. Each row retains status, attempt count, provider reference, latest safe error, same-day slot snapshot and dispatch timestamps. Previous channel rows and their IDs/statuses are preserved; separate delivery-attempt tables are removed. Existing bookings and consent remain unchanged. The GiST occupancy constraint is unchanged.

Migration `0009_local_booking_email.sql` adds `local_booking_emails`: one local simulation job per appointment, a clinic/template snapshot without patient contacts and a nullable log-completion timestamp. The job joins the booking transaction only for clinic-created bookings on localhost development/test when `SMTP_HOST` is absent or blank. It does not change existing tables or the GiST exclusion constraint.

Migration `0010_whatsapp_conversations.sql` adds `whatsapp_conversations` and `whatsapp_webhook_messages`. Sender numbers are indexed by a keyed hash; conversation contents (including the number and temporary booking details) are encrypted with a key derived from `BOOKING_DATA_KEY`. Meta message IDs prevent duplicate webhook processing. These tables do not contain raw message payloads or OTPs.

Migration `0011_whatsapp_notifications.sql` adds `appointments.whatsapp_number_verified`, set only when the booking is created from a signature-verified WhatsApp conversation. Notification events include `booking_created` and `appointment_cancelled`. Patient and clinic cancellation create a WhatsApp notification job in the same transaction only when the appointment has a verified WhatsApp number and active appointment-specific consent. Existing appointments default to an unverified number and are not backfilled. Migration `0015_staff_cancellation_rebooking_notice.sql` adds a same-day available-slot snapshot to cancellation notifications so the notice can include the nonclinical cancellation reason, current choices and a date-filtered booking link; the choices are informational and are never reserved.
