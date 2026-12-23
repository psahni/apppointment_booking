# Technical Understanding Notes — Nuvortiq Smart Booking

Plain-language mental model notes paired with exact code references so you can recall both the **everyday intuition** and the **exact implementation**.

---

## 1. Identity & Role Boundaries

### Plain-Language Mental Model
Instead of putting everyone in one big `users` table with a `role = 'patient' | 'staff' | 'admin'` column, Nuvortiq builds **two completely separate buildings** with different keys and different doors:

- **Patient building (`patient_auth`):** Patients can enter through **two doors**:
  1. **Email + one-time code (OTP)** — for patients booking on the website with email.
  2. **Inbound "Sign in with WhatsApp"** — for phone-first patients who booked on WhatsApp (no email or password required; explained in Section 4).
  - Even if a receptionist uses their work email to book a personal visit as a patient, that patient login only unlocks the patient building — it can **never** open any clinic or admin door.
- **Clinic building (`staff_auth`):** Only the doctor (`admin`) and receptionists (`staff`) live here, tracked in `staff_access`.
  - **Doctor (`admin`):** Signs in with Email + 4-digit PIN only (never an emailed login code).
  - **Staff (`staff`):** Signs in with Email + OTP code only (never a PIN).
  - Both share the same `/admin` screen, and the server — not the UI — enforces which login method is allowed.

### Why Cookie Caching Is Permanently Disabled (Immediate Revocation)
Some auth setups store a signed copy of your session inside a browser cookie ("cookie caching") so the server skips checking the database for a few minutes.

Nuvortiq **disables cookie caching globally from day one** (`cookieCache: { enabled: false }` and `disableCookieCache: true`). Every protected request checks PostgreSQL live:
- When the admin deactivates a staff member, a single transaction sets `staff_access.active = false`, deletes all their rows in `staff_session`, and deletes any pending login codes in `staff_verification`.
- Even though their browser still holds the old cookie, their very next click checks PostgreSQL, sees no active session/access, and blocks them immediately.

### Code Anchors
- Separate PostgreSQL schemas (`patient_auth`, `staff_auth`) & `staff_access` DB constraints (`staff_access_pin_owner`): `src/db/schema/auth.ts`
- Separate Better Auth instances, secrets (`patientSecret` vs. `staffSecret`), cookie prefixes (`nuvortiq-patient` vs. `nuvortiq-staff`), and `cookieCache: { enabled: false }`: `src/modules/identity/create-auth.ts`
- Live PostgreSQL session + active/role checks on every request: `src/modules/identity/access.ts`, `src/modules/identity/patient-access.ts`
- Immediate session & OTP wipe on staff deactivation (`setActive`): `src/modules/staff/service.ts`

---

## 2. Scheduling: Weekly Hours, `day_overrides`, and `reservations`

### Plain-Language Mental Model (The Front Door vs. The Appointment Notebook)
Imagine a real clinic with two separate things: **a sign on the front door** and **an appointment notebook on the desk**.

1. **Weekly Hours = The Permanent Sign on the Front Door**
   - Example: *"Clinic Open: Mon–Fri, 9:00 AM – 5:00 PM."*
   - Every Friday follows this automatically unless overridden.

2. **`day_overrides` = A Sticky Note Stuck Over the Door for ONE Specific Date**
   - Controls **when the clinic is open** on a single local calendar date (e.g. `2026-12-25`).
   - **Holiday (`mode = 'closed'`):** *"Closed for Christmas"* → zero slots that day.
   - **Special Hours (`mode = 'custom'`):** *"Open 1:00 PM – 5:00 PM only today"* → replaces that day's normal weekly hours.
   - Peeling off the sticky note ("Restore weekly hours") simply deletes the `day_overrides` row and reverts that date to the normal weekly schedule.

3. **`reservations` = The Busy Time Blocks Written Inside the Doctor's Notebook**
   - Controls **which exact UTC time slices are already taken** (`[starts_at, ends_at)`).
   - Stores two kinds of busy time in one table:
     - `kind = 'appointment'`: A booked visit (expanded to include `bufferBeforeMinutes` and `bufferAfterMinutes`).
     - `kind = 'block'`: A manual doctor break (e.g., *"1:00 PM – 2:00 PM: Lunch Break"*).

### Putting Them Together on One Real Day (Example: Friday, Dec 18)
- **Door sign + sticky note (`day_overrides`):** Clinic is open `1:00 PM – 5:00 PM`.
- **Notebook (`reservations`):**
  - `2:00 PM – 2:30 PM` is an `appointment`.
  - `3:00 PM – 3:30 PM` is a doctor `block`.
- **Bookable slots shown on `/book`:** Open hours (`1–5 PM`) **minus** busy notebook entries (`2:00–2:30`, `3:00–3:30`) = `1:00`, `1:30`, `2:30`, `3:30`, `4:00`, `4:30`.

### Why Keeping `day_overrides` and `reservations` Separate Matters
- **Restoring weekly hours keeps manual breaks intact:** Removing a sticky note (`day_overrides`) never wipes out lunch breaks or appointments written in the notebook (`reservations`).
- **Protecting existing bookings:** Before the doctor can close a day or shrink hours in `day_overrides` (or weekly hours), `assertAppointmentsFit` checks all future `appointment` rows in `reservations` — if any booked patient would fall outside the new hours, the change is blocked with `409 Conflict`.

---

## 3. Concurrency: Why Two Bookings Can Never Overlap

### The Problem
Imagine **Rahul** (on `/book`) and **Priya** (at the reception desk) both see *"10:00 AM is free!"* and click **Confirm** at the exact same millisecond. Without protection, both would read "free" and both would save into 10:00 AM → double booking.

Nuvortiq prevents this with **two stacked safety nets**:

### Layer 1: "Only One Pen for the Notebook" — Pessimistic Locking
- There is only **one pen** chained to the doctor's desk. Before checking availability or writing a booking/break/cancellation, a transaction must grab the pen first:
  ```sql
  SELECT id FROM doctor_profile WHERE id = 1 FOR UPDATE;
  ```
- This is **pessimistic locking**: it locks the doctor row up front, forcing concurrent writers to wait in line one at a time.
- Rahul grabs the pen, confirms 10:00 AM is free, writes his booking, and releases the pen. Priya then gets the pen, re-checks the notebook, immediately sees 10:00 AM is taken, and gets a clean *"That slot is no longer available"* response.

### Layer 2: "A Magic Notebook That Physically Refuses Overlapping Ink" — PostgreSQL GiST Exclusion Constraint
- Even if a future feature or script accidentally forgot to grab the pen first, PostgreSQL itself refuses any overlapping rows in `reservations`:
  ```sql
  ALTER TABLE "reservations" ADD CONSTRAINT "reservation_no_overlap"
    EXCLUDE USING gist (tstzrange("starts_at", "ends_at", '[)') WITH &&);
  ```
- Think of it like a `UNIQUE` constraint, except for **time ranges** instead of single values.
- Any overlapping insert fails at the database engine level with SQLSTATE `23P01`, which the booking service catches and converts into `409 SLOT_UNAVAILABLE`.
- **Single-doctor MVP note:** Today this works without PostgreSQL's `btree_gist` extension because `reservations` enforces `doctor_id = 1`. Moving to multiple doctors in V2 requires revising this constraint to scope non-overlap per `doctor_id` (using `btree_gist`).

### Code Anchors
- `day_overrides`, `reservations`, and `reservation_no_overlap` GiST constraint: `drizzle/0003_availability_overrides.sql`, `src/db/schema/scheduling.ts`
- Slot generation, multiple visit types & 15-min start grid: `src/modules/scheduling/engine.ts`
- Conflict guard before changing hours/overrides (`assertAppointmentsFit`): `src/modules/scheduling/constraints.ts`
- Pessimistic lock (`for("update")`) & `23P01` overlap mapping: `src/modules/booking/service.ts`

---

## 4. Phone-First WhatsApp Booking & "Sign in with WhatsApp"

### Plain-Language Mental Model ("The Valet Claim Ticket")
Instead of paying for SMS codes or forcing WhatsApp patients to type an email OTP, Nuvortiq uses a **valet claim ticket** handshake:

1. **Booking on WhatsApp (zero email required):**
   - A new patient taps **Book on WhatsApp** on the home page (opens `wa.me/<clinic-number>?text=book`).
   - Because Meta already verified their phone number when they messaged us, the bot only asks for their **Name** the very first time, creates their phone-linked profile in `patient_whatsapp_identities`, and lets them book immediately.
   - Next time they message `"book"`, the bot recognizes their verified phone and **skips asking for their name**.
2. **Signing in to the website with WhatsApp (two-channel handshake):**
   - On `/login`, the patient clicks **Sign in with WhatsApp**.
   - The server hands their browser two halves of a claim ticket:
     - A visible short code (e.g. `LOGIN J9B4CS87`) inside a WhatsApp button and QR code.
     - A hidden `HttpOnly` browser cookie (`nuvortiq-wa-login`) that stays locked inside that exact browser tab.
   - The patient taps Send in WhatsApp → Meta delivers the webhook with their verified phone + `LOGIN J9B4CS87` → our server marks the ticket `verified`.
   - Meanwhile, the browser quietly checks every 2 seconds (`/api/auth/patient/whatsapp/poll`), presents its hidden cookie, proves it is the same browser that started the login, consumes the 5-minute single-use ticket, and receives a real Better Auth patient session!
3. **Why phone-only accounts still work seamlessly with Better Auth:**
   - Better Auth expects an email field on `patient_auth.user`, so phone-only users get an internal non-routable placeholder (`wa-<hash>@whatsapp.local`, `email_verified = false`).
   - That placeholder is **never** shown in the UI, **never** emailed, and explicitly blocked (`403`) if anyone tries to request an email OTP for it.

### Code Anchors
- `patient_whatsapp_identities` & `whatsapp_login_challenges` schema + migration: `src/db/schema/auth.ts`, `drizzle/0025_whatsapp_phone_auth.sql`
- Challenge generation, webhook verification & cookie-bound polling: `src/modules/identity/whatsapp-login.ts`, `src/modules/identity/whatsapp-login-plugin.ts`
- WhatsApp bot `LOGIN <CODE>` intercept & returning-user shortcut: `src/modules/notifications/whatsapp/conversation-service.ts`
- Login UI & QR panel: `src/app/login/whatsapp-login-panel.tsx`, `docs/feature-plans/84-whatsapp-phone-first-auth/whatsapp-login-flow.excalidraw`
