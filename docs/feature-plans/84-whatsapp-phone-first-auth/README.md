# Feature Plan: #84 — Phone-First WhatsApp Booking & Sign in with WhatsApp

> **Governing Issue:** [#84](https://github.com/psahni/apppointment_booking/issues/84) *(scope revised to Phone-First WhatsApp Registration + Inbound "Sign in with WhatsApp" — zero SMS, zero Meta `AUTHENTICATION` template)*  
> **Editable Diagram:** [whatsapp-login-flow.excalidraw](./whatsapp-login-flow.excalidraw) (open in [excalidraw.com](https://excalidraw.com) or VS Code Excalidraw extension)  
> **Workflow:** Specification-Driven Development (SDD) — **Phase 1 Approved ✅ | Phase 2 Approved ✅ | Phase 3 Implemented & Verified**

---

## Visual Handshake — How "Sign in with WhatsApp" Works

![How Sign in with WhatsApp Works](./whatsapp-login-flow.svg)

---

## High-Level Flow

```mermaid
flowchart TD
    subgraph WA["1. Phone-First WhatsApp Booking (No Email OTP)"]
        W1["Patient messages Clinic on WhatsApp"] --> W2["Meta webhook verifies sender phone<br/>(X-Hub-Signature-256)"]
        W2 --> W3{"Existing WhatsApp<br/>patient account?"}
        W3 -- No --> W4["Ask Name only<br/>Auto-register phone-first account"]
        W3 -- Yes --> W5["Load existing patient account"]
        W4 --> W6["Pick Visit Type (if >1) -> Date -> Time -> Confirm"]
        W5 --> W6
        W6 --> W7["Book atomically in PostgreSQL<br/>Confirm directly in WhatsApp chat"]
    end

    subgraph WEB["2. Web /login — Email OTP or Sign in with WhatsApp"]
        L1["Patient opens /login"] --> L2{"Choose sign-in method"}
        L2 -- Email --> L3["Existing Email + OTP flow"]
        L2 -- "Sign in with WhatsApp" --> L4["Server creates 5-min single-use login code<br/>+ HttpOnly browser challenge nonce"]
        L4 --> L5["Show 'Open WhatsApp' wa.me link<br/>+ Desktop QR code"]
        L5 --> L6["Patient sends pre-filled code in WhatsApp"]
        L6 --> L7["Webhook verifies sender phone + code<br/>Replies free-form inside 24h window ($0)"]
        L7 --> L8["Waiting browser tab detects approval<br/>Issues patient session cookie"]
        L8 --> L9["Redirect to /appointments or /book"]
    end
```

---

## SDD Phase 1 — Scope & Problem Specification (Gate 1)

### 1. Title
**Phone-First WhatsApp Booking & Inbound "Sign in with WhatsApp"**

### 2. Description
Today, patients messaging the clinic on WhatsApp must provide an email address, leave WhatsApp, wait for an email OTP, and paste it back into chat just to check available dates. Meanwhile, the website (`/login`) only supports email OTP.

This feature removes email verification friction from WhatsApp by registering WhatsApp patients directly using their cryptographically verified WhatsApp phone number and name (no email required), and lets patients sign in on the website using **inbound "Sign in with WhatsApp"** (`wa.me` link / QR code) alongside the existing Email OTP flow — with **no SMS integration** and **no paid Meta `AUTHENTICATION` template**.

---

### 3. Scope

#### In Scope
1. **Phone-first WhatsApp registration & booking (no email OTP):**
   - Patients booking on WhatsApp register automatically using their webhook-verified E.164 phone number and provided name.
   - Skip mandatory email entry and email OTP on WhatsApp (go straight from Name → Visit Type / Date / Time → Confirm).
   - Existing email-linked WhatsApp patients (`whatsapp_patient_links`) continue working seamlessly without losing access to past or upcoming bookings.
   - Phone-only WhatsApp patients can view and self-cancel their upcoming bookings directly inside WhatsApp chat without any email prompt.
2. **Inbound "Sign in with WhatsApp" on `/login`:**
   - Keep existing **Email + OTP** login on `/login` untouched.
   - Add a **"Sign in with WhatsApp"** option (visible when WhatsApp conversation + clinic public WhatsApp number are configured).
   - Clicking it generates a short-lived (5-minute), single-use login code bound to the requesting browser, displaying a 1-tap `https://wa.me/<clinic-number>?text=...` button (mobile/desktop) and a scannable QR code (desktop).
   - When the patient sends that pre-filled message in WhatsApp, the existing `/api/webhooks/whatsapp` handler verifies the Meta signature, resolves the patient account by phone number, approves the challenge, and sends a free-form confirmation reply inside the free 24-hour service window.
   - The open `/login` browser tab detects verification, creates a standard isolated patient session (`nuvortiq-patient`), and redirects to `/appointments` or `/book`.
3. **Web booking & appointments for phone-only patients:**
   - Phone-only patients signed in via WhatsApp can use `/appointments` (view & cancel) and `/book` (book new visits without being forced to enter a verified email).
   - Clinic views (`/admin/appointments`, `/admin/calendar`) cleanly handle appointments that have a phone number and no email address.
4. **Notification rules when email is absent:**
   - Skip queueing email notifications (`booking_created`, `appointment_cancelled`, `appointment_rescheduled`, `reminder_24h`, `reminder_2h`) when an appointment has no email address — never create failing email jobs.
   - Keep WhatsApp in-chat confirmations, consented cancellation notices, and consented 24h/2h reminders working normally.
5. **Security & domain invariants:**
   - Zero account-takeover paths: never attach or merge an email onto a phone account without verified ownership of both channels.
   - Anti-session-fixation: only the browser that initiated the login challenge can claim the resulting session.
   - Preserve strict patient/staff session isolation (WhatsApp login never grants `/admin` access).
   - Preserve booking fairness (1 active booking per clinic day, 3-hour cancellation cooldown after 2 cancellations) and PostgreSQL non-overlap constraints (`0003` GiST exclusion).

#### Out of Scope
- SMS OTP or any third-party SMS provider integration.
- Outbound server-initiated WhatsApp OTPs / Meta `AUTHENTICATION` template provisioning.
- Anonymous unauthenticated `/book` guest checkout with single-appointment manage links *(previous #84 draft — deferred/replaced unless explicitly requested later)*.
- Account merging UI between separate email-only and phone-only patient accounts.
- Patient rescheduling (patients still cancel and book again separately).
- Multi-clinic, multi-branch, or multi-doctor support.

---

### 4. Problem Specification & Acceptance Criteria

#### A. Phone-First WhatsApp Booking & Cancellation
- [ ] **AC-1:** A brand-new WhatsApp sender tapping **Book appointment** is asked only for their **Name**, automatically registered with their webhook-verified E.164 phone number, and taken straight to visit-type/date selection without any email OTP step.
- [ ] **AC-2:** A returning WhatsApp sender is recognized automatically by their verified phone number and can book or cancel without re-verifying email.
- [ ] **AC-3:** Existing patients previously linked via `whatsapp_patient_links` retain access to their bookings on both WhatsApp and Email login.
- [ ] **AC-4:** A phone-only WhatsApp patient can cancel upcoming confirmed bookings directly in WhatsApp chat following the existing 2-hour late-cancellation rule and cooldown rules.

#### B. Inbound "Sign in with WhatsApp" on `/login`
- [ ] **AC-5:** `/login` presents both **Email OTP** (existing) and **"Sign in with WhatsApp"** (when configured). When WhatsApp public number / webhook config is absent, `/login` gracefully renders Email OTP only.
- [ ] **AC-6:** Starting "Sign in with WhatsApp" generates a single-use, 5-minute expiring login challenge tied to an HttpOnly browser nonce, rendering both a clickable `wa.me` link and a desktop QR code.
- [ ] **AC-7:** Sending the pre-filled login message to the clinic's WhatsApp webhook verifies the challenge without interrupting or corrupting an unrelated booking conversation, replies in WhatsApp (free-form, inside the 24h window), and enables the originating browser tab to automatically complete sign-in and redirect to `/appointments` or `/book`.
- [ ] **AC-8:** Expired, tampered, already-used, or cross-browser login challenges are rejected cleanly with a clear retry prompt and never issue a session.
- [ ] **AC-9:** Zero phone enumeration: `/login` never asks for or validates another person's phone number before WhatsApp proof of ownership.

#### C. Web Experience, Bookings & Notifications
- [ ] **AC-10:** A phone-only patient signed in via WhatsApp can view/cancel their bookings on `/appointments` and book a new visit on `/book` without being blocked by a missing email.
- [ ] **AC-11:** Appointments booked without an email decrypt and display cleanly on `/appointments`, `/admin/appointments`, and `/admin/calendar`, and never enqueue failing email notification jobs.
- [ ] **AC-12:** Daily booking limit (1 active booking/day) and cancellation cooldown (3 hours after 2 cancellations) are enforced identically for phone-first and email-first patient accounts.

#### D. Security, Isolation & Verification
- [ ] **AC-13:** WhatsApp sign-in sessions stay strictly inside `patient_auth` and can never access `/admin` or staff APIs.
- [ ] **AC-14:** Additive PostgreSQL migration preserves all existing tables, data, and the `0003` GiST non-overlap exclusion constraint.
- [ ] **AC-15:** Unit tests, real disposable-PostgreSQL integration tests, lint, typecheck, and production build all pass without requiring live Meta credentials.

---

### 5. Confirmed Decisions (Phase 1 Approved ✅)

1. **Web "Sign in with WhatsApp" audience:** **Allow both new and returning WhatsApp numbers** (Option 1A — user-initiated inbound message = zero spam risk and \$0 Meta cost).
2. **Email during WhatsApp booking:** **Skip email completely** in WhatsApp chat (Option 2A — Name → Visit Type → Date → Time → Confirm).
3. **Issue & config:** Update GitHub Issue **#84** to match this approved scope, and gate web "Sign in with WhatsApp" on optional `WHATSAPP_PUBLIC_NUMBER` (+ `WHATSAPP_CONVERSATION_ENABLED=true`).

---

## SDD Phase 2 — Technical Design (Gate 2)

### 1. Architecture & Request Flows

#### A. Phone-First Patient Identity (Better Auth–Compatible, Zero Hacks)
Better Auth’s `patient_auth.user` expects a non-null unique `email` string. Rather than fighting Better Auth’s internal user schema:
- **Phone-first accounts** are stored as normal `patient_auth.user` rows with:
  - `email`: deterministic non-routable internal identifier `wa-<senderHash.slice(0, 32)>@whatsapp.local`
  - `email_verified`: `false`
  - Paired with a row in a new `patient_whatsapp_identities` table (`patient_user_id` PK, unique keyed `sender_hash`, AES-256-GCM encrypted `phone_ciphertext` using `BOOKING_DATA_KEY`).
- **Safety rules:**
  - The Better Auth `before` hook in `src/modules/identity/create-auth.ts` explicitly rejects any email ending in `@whatsapp.local`, so no one can ever request or verify an email OTP against an internal placeholder.
  - Internal `@whatsapp.local` placeholders are **never** exposed to UI, receipts, `appointments.contact_ciphertext`, or outbound emails. A helper `verifiedEmailOf(user)` returns `user.email` only when `user.emailVerified === true`, else `null`.
  - A patient session is considered valid in `patient-access.ts` and `booking/access.ts` when **either** `patient_auth.user.email_verified = true` **or** a matching row exists in `patient_whatsapp_identities`.
  - Existing `whatsapp_patient_links` (legacy email-verified WhatsApp links) remain intact so prior email-linked patients keep full access via email login; active conversations with an existing `patientUserId` seamlessly link into `patient_whatsapp_identities` when unclaimed.

#### B. Phone-First WhatsApp Booking & Cancellation (`conversation-service.ts`)
1. On every inbound webhook message (`POST /api/webhooks/whatsapp`):
   - **Web login check first:** Before touching conversation state, check if the trimmed text matches `^login\s+([a-z0-9]{6,12})$` (case-insensitive). If so, process the login challenge without disturbing any active booking conversation.
   - Otherwise, look up `patient_whatsapp_identities` by `senderHash = vault.senderHash(phone)`. If found, hydrate `data.patientUserId` and `data.senderHash` automatically.
2. **Book appointment flow:**
   - `MAIN_MENU` → `WAITING_FOR_NAME` (*"What name should we use for your appointment?"*).
   - On valid name: atomically resolve or create the phone-first patient account (`patient_auth.user` + `patient_whatsapp_identities` with encrypted E.164 phone) and go **directly** to `openBookingStart(data)` (`SELECTING_VISIT_TYPE` if >1 active type, else `SELECTING_DATE` → `SELECTING_SLOT` → `CONFIRMING_BOOKING`).
   - **No `WAITING_FOR_EMAIL` or `WAITING_FOR_CODE` step.**
   - `bookForWhatsApp` receives principal `{ userId, senderHash }` (re-verified inside the locked PostgreSQL transaction via `patient_whatsapp_identities FOR SHARE`), encrypts `{ name, phone }` (no email) in `contact_ciphertext`, sets `whatsapp_number_verified = true`, and commits atomically with daily-limit & 3-hour cooldown checks.
3. **Cancel appointment flow:**
   - When the patient taps **Cancel appointment** or sends `"cancel appointment"`: resolve `patient_whatsapp_identities` by `senderHash`, list upcoming confirmed bookings, and cancel immediately after confirmation — **no email prompt**.

#### C. Inbound "Sign in with WhatsApp" on `/login`
Modeled directly on `adminPinPlugin` (`src/modules/identity/admin-pin-plugin.ts`) using a new Better Auth plugin (`whatsappLoginPlugin`) mounted under the existing `/api/auth/patient/` allowlist:
1. **Start (`POST /api/auth/patient/whatsapp/start`):**
   - Verifies origin and that WhatsApp login is enabled (`WHATSAPP_CONVERSATION_ENABLED=true` + valid E.164 `WHATSAPP_PUBLIC_NUMBER`, and not in `PATIENT_DEMO_MODE`).
   - Generates an 8-character unambiguous uppercase code (e.g., `K7M9P2XQ`, ~40 bits entropy) and a 32-byte random `browserToken`.
   - Inserts keyed HMAC hashes (`code_hash`, `browser_token_hash`) into `whatsapp_login_challenges` with `status = 'pending'` and `expires_at = now + 5 minutes`.
   - Sets an **HttpOnly, SameSite=Lax, Path=/api/auth/patient, Max-Age=300** cookie (`nuvortiq-wa-login`, `Secure` on HTTPS) holding `browserToken`.
   - Returns `{ code, whatsappUrl: "https://wa.me/<digits>?text=LOGIN%20<code>", qrSvg, expiresAt }` (`Cache-Control: private, no-store`).
2. **Webhook Verification (`POST /api/webhooks/whatsapp`):**
   - Deduplicates by Meta `messageId` in `whatsapp_webhook_messages`.
   - Locks matching `pending` unexpired `whatsapp_login_challenges` row (`FOR UPDATE`).
   - If invalid/expired: replies free-form in WhatsApp asking the user to tap **Sign in with WhatsApp** again for a fresh code.
   - If valid: resolves or creates the patient account for `senderHash` (`patient_auth.user` + `patient_whatsapp_identities`), marks challenge `status = 'verified'`, `patient_user_id = userId`, `verified_at = now`, and replies free-form inside the free 24-hour service window: *"You’re verified! Return to your browser tab to continue."*
3. **Browser Poll & Claim (`POST /api/auth/patient/whatsapp/poll`):**
   - Reads `nuvortiq-wa-login` HttpOnly cookie, hashes `browserToken`, and locks the matching challenge (`FOR UPDATE`):
     - Missing / expired / already consumed → clears cookie, returns `{ status: "expired" }`.
     - Still `pending` → returns `{ status: "pending" }`.
     - `verified` with `patient_user_id` → atomically sets `status = 'consumed'`, `consumed_at = now`, creates a real Better Auth patient session via `ctx.context.internalAdapter.createSession(patientUserId)`, sets the `nuvortiq-patient` session cookie via `setSessionCookie`, clears `nuvortiq-wa-login`, and returns `{ status: "authenticated" }`.
   - The `/login` client stops polling on `authenticated` or `expired` (polling every 2s while active) and navigates cleanly to `destination` (`/appointments` or `/book`).

#### D. Web `/book`, Admin Views & Notifications Without Email
- `contactSchema` (`src/modules/booking/models.ts`) makes `email` optional (`email?: string`); `clinicBookingSchema` keeps `email` required for receptionist bookings.
- `hosted.ts` returns `{ email: string | null, phone: string | null, availability }`.
  - On `/book`: when `email` is `null`, hide the read-only "Verified email" input, pre-fill their verified WhatsApp phone number, and show a subtle *"Signed in with WhatsApp"* indicator. If they book with their verified WhatsApp number, set `whatsapp_number_verified = true` so consented cancellation notices work seamlessly.
- `service.ts` passes `hasEmail: Boolean(contact.email)` to `events.created`.
  - `emailBookingEvents.created` and `reminderBookingEvents.created` skip inserting `channel = 'email'` notification rows when `!hasEmail`.
  - `emailCancellationEvents` and `rescheduleRemindersForAppointment` check whether the decrypted appointment contact has an email before queueing email rows (with `delivery.ts` retaining its existing `MISSING_PATIENT_EMAIL` suppression guard as defense in depth).
- `/admin/appointments` (`doctor-appointments.tsx`) renders `appointment.contact.email` only when present (showing *"No email (WhatsApp)"* when absent).

---

### 2. Schema & Migration Impact (`drizzle/0025_whatsapp_phone_auth.sql`)

**Additive migration only — preserves all existing tables, data, and the `0003` PostgreSQL GiST occupancy exclusion constraint (`reservation_no_overlap`).**

1. **New table: `patient_whatsapp_identities`** (in `src/db/schema/notifications.ts` or `src/db/schema/auth.ts`):
   - `patient_user_id` (`text`, primary key, references `patient_auth.user(id)` on delete cascade)
   - `sender_hash` (`text`, not null, unique)
   - `phone_ciphertext` (`text`, not null)
   - `verified_at` (`timestamptz`, not null)
2. **New table: `whatsapp_login_challenges`** (in `src/db/schema/auth.ts`):
   - `id` (`uuid`, primary key, default random)
   - `code_hash` (`text`, not null, unique)
   - `browser_token_hash` (`text`, not null, unique)
   - `status` (`text`, not null, default `'pending'`, `CHECK (status IN ('pending', 'verified', 'consumed'))`)
   - `patient_user_id` (`text`, nullable, references `patient_auth.user(id)` on delete cascade)
   - `expires_at` (`timestamptz`, not null)
   - `verified_at` (`timestamptz`, nullable)
   - `consumed_at` (`timestamptz`, nullable)
   - `created_at` (`timestamptz`, not null, default now)
   - Check constraint ensuring `status = 'pending' => patient_user_id IS NULL`, `status IN ('verified', 'consumed') => patient_user_id IS NOT NULL AND verified_at IS NOT NULL`, and `status = 'consumed' => consumed_at IS NOT NULL`.
   - Index on `expires_at` for tidy cleanup of stale challenges.
3. **No changes** to `appointments`, `reservations`, `booking_audit`, `booking_requests`, `staff_auth.*`, or `whatsapp_conversations` state constraints (existing states remain valid so no in-flight row breaks).

---

### 3. API, Environment & UI Contract

| Surface | Contract |
| :--- | :--- |
| **Env var (optional)** | `WHATSAPP_PUBLIC_NUMBER` — clinic's public WhatsApp E.164 number (e.g., `+919876543210`). When absent or `WHATSAPP_CONVERSATION_ENABLED !== "true"` or `PATIENT_DEMO_MODE === "true"`, `/login` hides "Sign in with WhatsApp" and shows Email OTP only. |
| **Dependency (pinned)** | `uqr` — tiny zero-dependency pure-TS QR SVG generator for rendering desktop QR codes server-side. |
| `POST /api/auth/patient/whatsapp/start` | Origin-checked, `Cache-Control: private, no-store`. Sets `nuvortiq-wa-login` HttpOnly cookie. Returns `200 { code, whatsappUrl, qrSvg, expiresAt }` or `503` if unavailable. |
| `POST /api/auth/patient/whatsapp/poll` | Origin-checked, `Cache-Control: private, no-store`. Reads `nuvortiq-wa-login` cookie. Returns `200 { status: "pending" \| "expired" \| "authenticated" }` (setting `nuvortiq-patient` session cookie on `authenticated`). |
| `POST /api/webhooks/whatsapp` | Unchanged signature verification. Intercepts `LOGIN <CODE>` before conversation state machine; approves challenge and replies free-form. Phone-first booking asks Name → Visit Type/Date/Slot → Confirm with zero email OTP. |
| `/login` UI | Keeps Email OTP as default; adds a clean **"Continue with WhatsApp"** divider/button (when enabled) that transitions into a waiting panel showing: primary **"Open WhatsApp"** button, scannable QR code, copyable/visible code, countdown, "Generate new code", and "Back to email sign-in". |
| `/book` UI | Works seamlessly for both email-verified patients (shows Verified email) and WhatsApp-verified phone-only patients (pre-fills verified phone, omits email input). |
| `/admin/appointments` UI | Displays phone cleanly even when `contact.email` is absent. |

---

### 4. Files to Create / Modify

**Database & Migrations:**
- `src/db/schema/auth.ts` — add `patientWhatsappIdentities` & `whatsappLoginChallenges` tables
- `drizzle/0025_whatsapp_phone_auth.sql` (+ Drizzle meta snapshot) — additive migration

**Identity & WhatsApp Auth:**
- `src/modules/identity/whatsapp-login.ts` *(new)* — challenge creation/verification/consumption, QR SVG rendering, `WHATSAPP_PUBLIC_NUMBER` config reader, phone-first patient upsert helper, encrypted phone helper
- `src/modules/identity/whatsapp-login-plugin.ts` *(new)* — Better Auth plugin registering `/whatsapp/start` and `/whatsapp/poll` with native `createSession` + `setSessionCookie`
- `src/modules/identity/create-auth.ts` — mount `whatsappLoginPlugin` + reject `@whatsapp.local` in email-OTP `before` hook
- `src/modules/identity/patient-http.ts` — allowlist `whatsapp/start` & `whatsapp/poll` with origin checks and JSON pass-through
- `src/modules/identity/patient-access.ts` — accept sessions whose user has `emailVerified = true` **or** a `patient_whatsapp_identities` row

**WhatsApp Bot, Booking & Notifications:**
- `src/modules/notifications/conversation-service.ts` & `conversation-messages.ts` — intercept `LOGIN <CODE>` web login messages; phone-first registration after Name (skip email OTP); phone-first cancellation without email prompt
- `src/modules/booking/models.ts`, `access.ts`, `hosted.ts`, `service.ts`, `patient-cancellation.ts`, `events.ts` — optional email on `PatientContact`, phone-first principal verification, pre-filled verified phone on `/book`, `hasEmail` flag on booking events
- `src/modules/notifications/events.ts`, `reminders.ts` — skip queueing email jobs when appointment has no email

**UI & Config:**
- `src/app/login/page.tsx`, `src/app/login/patient-login-form.tsx`, `src/app/login/whatsapp-login-panel.tsx` *(new)* — "Sign in with WhatsApp" button, `wa.me` link, QR code, and polling state
- `src/app/book/booking-form.tsx`, `booking-details.tsx`, `booking-review.tsx` — support `email: string | null` and pre-filled verified phone
- `src/app/admin/appointments/doctor-appointments.tsx` — gracefully render phone-only appointments without email
- `package.json` & `.env.example` — pin `uqr` and document optional `WHATSAPP_PUBLIC_NUMBER`

**Tests:**
- Unit tests (`tests/unit/`) for login code parsing, `WHATSAPP_PUBLIC_NUMBER` config, `@whatsapp.local` guard, optional email contact schema, and email-job skipping.
- Real PostgreSQL integration tests (`tests/integration/`) for migration `0025`, phone-first WhatsApp booking + cancellation without email, daily limit & 3-hour cooldown enforcement, full inbound `LOGIN <CODE>` webhook → browser poll → session cookie → `/appointments` + `/book` flow, cross-browser/replay/expiry rejection, and patient/staff isolation.

---

### 5. Verification Plan

After implementing on a clean feature branch off `main` (and updating GitHub Issue #84):
1. `pnpm lint`
2. `pnpm typecheck`
3. `pnpm test` (unit suite)
4. `pnpm test:integration` (real embedded PostgreSQL suite, including migration `0025` replay)
5. `pnpm build` (Next.js webpack production build)
6. Playwright / local verification of `/login` ("Sign in with WhatsApp" + Email OTP fallback), webhook login approval, `/book`, `/appointments`, and `/admin/appointments`, followed by Neon Preview migration (`pnpm db:migrate:preview`) and `vercel-preview` verification before merging to `main`.

---

## SDD Phase 3 — Implementation & Verification

Implemented on branch `feat/84-whatsapp-phone-auth` against GitHub Issue [#84](https://github.com/psahni/apppointment_booking/issues/84).

### Verification Evidence
- `pnpm lint` — **passed** (0 errors)
- `pnpm typecheck` — **passed** (0 errors)
- `pnpm test` — **14 / 14 files, 171 / 171 unit tests passed**
- `pnpm test:integration` — **12 / 12 files, 379 / 379 real embedded-PostgreSQL tests passed** (including migration `0025_whatsapp_phone_auth.sql` replay, phone-first WhatsApp booking/cancellation, inbound `LOGIN <CODE>` webhook → browser poll → session cookie, single-use/cross-browser/expiry/isolation checks, and email-less web booking/notification skipping)
- `pnpm test:e2e` — **89 / 89 Playwright Chromium E2E tests passed** (including new `tests/e2e/whatsapp-phone-auth.spec.ts`)
- `pnpm build` — **passed** (Next.js webpack production build)
- Documented runnable scenarios added: `tests/scenarios/1-local/04-patient-whatsapp-phone-auth.md` (`scripts/scenarios/local-whatsapp-phone-auth.mjs`) and `tests/scenarios/2-preview/01-patient-whatsapp-booking.md` (`scripts/scenarios/preview-whatsapp-booking.mjs`) — both executed and verified **PASS**

### Next Step (Preview-First Release Flow)
1. Set `WHATSAPP_PUBLIC_NUMBER` in `.env.preview` / Vercel Preview environment variables (E.164 format, e.g. `+91...`) alongside `WHATSAPP_CONVERSATION_ENABLED=true`.
2. Apply migration `0025` to Neon Preview (`pnpm db:migrate:preview`), merge `feat/84-whatsapp-phone-auth` into `vercel-preview`, push, and verify end-to-end on Vercel Preview before merging to `main`.
