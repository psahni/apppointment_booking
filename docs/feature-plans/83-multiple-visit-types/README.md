# Feature Plan: #83 — Multiple Visit Types & Configurable Appointment Durations

> **GitHub Issue:** [#83 — Add multiple visit types and configurable appointment durations](https://github.com/psahni/apppointment_booking/issues/83)  
> **Editable Diagram:** [visit-types-flow.excalidraw](./visit-types-flow.excalidraw) (open in [excalidraw.com](https://excalidraw.com) or VS Code Excalidraw extension)

---

## Visual Flow

![Multiple Visit Types & Durations Flow](./visit-types-flow.svg)

---

## 1. Problem & Goal (In Plain English)

Right now, the clinic can only set **one** appointment duration in `doctor_profile` (for example, 20 minutes for every visit). Almost every real specialist clinic needs multiple appointment lengths — such as:
- **New Consultation** — 30 min *(optional fee label, e.g. `₹500`)*
- **Follow-up Visit** — 15 min *(optional fee label, e.g. `Free (within 7 days)`)*
- **Minor Procedure** — 45 min *(optional fee label, or left blank)*

*(Patients still book for free and pay in person at the clinic — there is no online payment or checkout in #83.)*

**Goal of #83:**  
Let the doctor define multiple visit types with their own durations and optional display fee labels, calculate fitting slots automatically for whichever type is selected, and display the visit type clearly everywhere — while keeping the single-doctor simplicity and zero-double-booking database guarantees.

---

## 2. Scope

### In scope
- **Admin management (`/admin/settings`):** Admin can create, edit, reorder, pick a default, and turn visit types on/off. The system always requires at least one active visit type and blocks non-admin edits.
- **Zero-breakage upgrade:** A database migration automatically creates one default active visit type (e.g., `"Consultation"`) from the clinic's existing `doctor_profile.duration_minutes` so existing deployments and tests keep working seamlessly.
- **Dynamic slot calculation:** Slots recalculate automatically for the selected visit type's duration (plus clinic buffers) against weekly hours, date overrides, personal breaks, lead time, booking horizon, and existing bookings.
- **Smart single-type shortcut:** If a clinic only has **1 active visit type**, it is selected automatically so patients don't see an extra unnecessary step.
- **Booking & schedule surfaces:**
  - **Patient web (`/book`):** Pick visit type (name, duration, optional fee label) → see matching slots → confirm.
  - **Receptionist booking (`/admin/book`):** Staff picks the visit type when booking for a caller/walk-in.
  - **WhatsApp chat booking:** Patients pick an active visit type before picking a date (auto-skipped if only 1 active type exists). *(See open decision #2 below.)*
  - **Agenda, calendar, patient list & emails:** Show visit type name + duration on confirmation receipts, `/appointments`, `/admin/appointments`, `/admin/calendar`, and outbound emails.
- **Reschedule & cancellation backfill:** Doctor rescheduling and same-day cancellation slot suggestions use that appointment's duration so suggested replacement slots actually fit.
- **Historical safety:** Each booked appointment stores a snapshot of its `visit_type_name` and `duration_minutes`. Renaming, resizing, or deactivating a visit type later never alters past or already-booked appointments.

### Out of scope
- Online payments or deposits (`fee_label` is display-only text; payments belong to Phase 3).
- Different weekly working hours per visit type (all visit types share the doctor's clinic hours and breaks).
- Multi-doctor support (remains single-doctor MVP).

---

## 3. Two Decisions to Confirm Before Coding

1. **Buffers (padding before/after visits):**
   - **Recommended (simpler):** Keep buffer-before and buffer-after as one shared clinic setting (like today). Each visit type only needs: **Name, Duration, Optional Description, Optional Fee Label, Default, Active**. Faster for a doctor to set up and less clutter.
   - **Alternative:** Also allow custom buffer-before / buffer-after overrides on every individual visit type.

2. **WhatsApp chat booking support:**
   - **Recommended:** Include visit-type selection inside WhatsApp chat in this same feature (skipped automatically when only 1 active type exists) so web and WhatsApp never fall out of sync.
   - **Alternative:** Ship web + admin first, and add WhatsApp chat selection in a small follow-up slice.

---

## 4. Proposed Technical Design

### A. Database Schema & Migration (`0023_visit_types.sql`)
1. **New table: `visit_types`** (in `src/db/schema/clinic.ts`):
   - `id` (`uuid`, primary key, default random)
   - `doctor_id` (`integer`, references `doctor_profile.id`, `CHECK (doctor_id = 1)`)
   - `name` (`text`, 1–80 chars, required)
   - `description` (`text`, nullable, max 200 chars)
   - `fee_label` (`text`, nullable, max 40 chars — display-only, e.g. `"₹1,500"` or `"$100"`)
   - `duration_minutes` (`integer`, `CHECK (duration_minutes BETWEEN 5 AND 240)`)
   - `sort_order` (`integer`, default `0`)
   - `is_active` (`boolean`, default `true`)
   - `is_default` (`boolean`, default `false`)
   - `created_at`, `updated_at` (`timestamptz`)
   - **Database guardrails:**
     - Partial unique index ensuring **at most one `is_default = true`** row (`WHERE is_default = true`).
     - Check constraint: a default visit type must also be active (`NOT is_default OR is_active`).
2. **Update `appointments`** (in `src/db/schema/booking.ts`):
   - Add nullable `visit_type_id` (`uuid`, references `visit_types.id` with `ON DELETE SET NULL`)
   - Add nullable `visit_type_name` (`text` — snapshotted at booking time)
   - Keep existing `duration_minutes`, `ends_at = starts_at + duration_minutes`, and buffer columns untouched.
   - **Preserves `0003` PostgreSQL GiST exclusion constraint (`reservation_no_overlap`)** — so mixed-duration bookings (e.g., a 45m procedure and a 15m follow-up) can never overlap under concurrency.
3. **Migration backfill:**
   - For any existing clinic that already has a `doctor_profile` row, insert one default active visit type (`name = 'Consultation'`, `duration_minutes = doctor_profile.duration_minutes`, `is_default = true`, `is_active = true`).
   - Also keep `doctor_profile.duration_minutes` synced to the default visit type's duration for smooth backward compatibility.

### B. Availability & Shared Booking Engine
- **Slot engine (`src/modules/scheduling/engine.ts` & `slots.ts`):**
  - `slots.read(date, excludeReservationId?, visitTypeId?)` loads active `visit_types` alongside clinic config.
  - Resolves the requested `visitTypeId` (or falls back to the active default when omitted; returns a clear `400/404` if an unknown or inactive `visitTypeId` is explicitly requested).
  - **Slot start-time stepping rule (confirmed):**
    - When the clinic has **only 1 active visit type**, keep today's exact stepping (`bufferBefore + duration + bufferAfter`) so existing single-duration schedules behave unchanged.
    - When the clinic has **multiple active visit types**, evaluate candidate start times on a **15-minute grid** (falling back to the visit's own duration for any visit type shorter than 15 minutes), checking each candidate's full `duration + buffers` against clinic hours, breaks, and existing UTC `reservations`. This prevents wasted free windows (e.g., a 45-min procedure still fits cleanly inside a free `11:00–12:00` hour after earlier 15-min and 30-min bookings) while guaranteeing zero overlaps.
  - Returns the active `visitTypes` list and `selectedVisitTypeId` in the availability response so UI surfaces stay in sync.
- **Shared booking service (`src/modules/booking/service.ts`):**
  - Accepts optional `visitTypeId` (defaults to the active default visit type if omitted).
  - Inside the locked PostgreSQL transaction (`doctor_profile` row lock):
    1. Verifies the chosen visit type exists and `is_active = true` (rejects with `409 VISIT_TYPE_UNAVAILABLE` if deactivated between opening the page and clicking Confirm).
    2. Includes `visitTypeId` in the request idempotency fingerprint (`booking_requests`).
    3. Re-checks slot availability using that visit type's `durationMinutes`.
    4. Inserts `reservations` with exact buffered UTC bounds and `appointments` with `visitTypeId`, `visitTypeName`, and `durationMinutes`.
    5. Includes `visitTypeName` in the returned `BookingReceipt`.
- **Rescheduling & same-day cancellation slots:**
  - `doctor-appointments.ts` (reschedule) and `notifications/events.ts` (`computeSameDaySlots`) use the appointment's own `durationMinutes` instead of always falling back to `doctor_profile.durationMinutes`.

### C. API & UI Surfaces
- **Admin settings (`/admin/settings` & `/api/admin/settings` or `/api/admin/visit-types`):**
  - Manage visit types inside `/admin/settings` with simple add/edit/reorder/default/toggle-active controls.
  - Server enforces: admin-only session, at least 1 active visit type always remains, and if the default is deactivated another active type must be set as default.
- **Patient web booking (`/book` & `/api/patient/availability`, `/api/patient/bookings`):**
  - Show clean visit-type selector cards (name, duration, optional fee label) when >1 active type exists; switching visit type refetches available slots for the selected date.
  - Show selected visit type in Details, Review, and Confirmation screens.
- **Receptionist booking (`/admin/book` & `/api/admin/bookings/availability`, `/api/admin/bookings`):**
  - Add a visit-type dropdown/picker that reloads fitting slots for staff bookings.
- **Views & emails:**
  - Show visit type name + duration badge/line on `/appointments`, `/admin/appointments`, `/admin/calendar`, and appointment emails (`booking_created`, `appointment_cancelled`, `appointment_rescheduled`).
- **WhatsApp chat *(if confirmed in Decision #2)*:**
  - Add a `SELECTING_VISIT_TYPE` state in `whatsapp_conversations` (with migration check-constraint update) shown only when >1 active visit type exists; store `visitTypeId` in encrypted conversation state and pass it into `bookForWhatsApp`.

---

## 5. Files to Create / Modify

**Database & Migrations:**
- `src/db/schema/clinic.ts` — add `visitTypes` table
- `src/db/schema/booking.ts` — add `visitTypeId` and `visitTypeName` on `appointments`
- `drizzle/0023_visit_types.sql` (+ Drizzle meta snapshot) — migration + backfill

**Core Modules:**
- `src/modules/clinic/configuration.ts`, `repository.ts`, `service.ts`, `http.ts` — visit types schema, validation, and admin persistence
- `src/modules/scheduling/slots.ts`, `calendar.ts`, `service.ts` — duration-aware availability and calendar display
- `src/modules/booking/models.ts`, `service.ts`, `hosted.ts`, `hosted-http.ts`, `clinic-booking.ts`, `clinic-booking-http.ts`, `patient-appointments.ts`, `doctor-appointments.ts` — `visitTypeId` support, snapshotting, and duration-aware reschedule
- `src/modules/notifications/events.ts`, `delivery.ts` — duration-aware same-day slots + visit type in emails *(and `conversation-service.ts` / `conversation-messages.ts` if WhatsApp chat is included)*

**UI Pages & Components:**
- `src/app/admin/settings/settings-form.tsx` — Visit Types management section
- `src/app/book/booking-form.tsx`, `booking-details.tsx`, `booking-review.tsx` — visit type picker & summary
- `src/app/admin/book/clinic-booking-form.tsx` — staff visit type picker
- `src/app/appointments/page.tsx`, `src/app/admin/appointments/*`, `src/app/admin/calendar/*` — display visit type + duration

**Tests:**
- Unit & disposable PostgreSQL integration tests covering mixed-duration slots, concurrent non-overlap, admin CRUD/guardrails, historical snapshot integrity, and booking/reschedule flows.

---

## 6. Verification Plan

After implementing on a clean feature branch off `main`:
- `pnpm lint`
- `pnpm typecheck`
- `pnpm test` (unit suite)
- `pnpm test:integration` (real embedded PostgreSQL suite, including migration `0023`)
- `pnpm build` (Next.js webpack production build)
