# Feature Plan: #71 — Dynamic Patient WhatsApp Recipients for Web Bookings

> **GitHub Issue:** [#71 — Support dynamic patient WhatsApp recipients for consented web bookings](https://github.com/psahni/apppointment_booking/issues/71)  
> **Editable Diagram:** [whatsapp-dynamic-flow.excalidraw](./whatsapp-dynamic-flow.excalidraw) (open in [excalidraw.com](https://excalidraw.com) or VS Code Excalidraw extension)

---

## Visual Flow

![Dynamic Patient WhatsApp Delivery Flow](./whatsapp-dynamic-flow.svg)

---

## 1. Problem & Goal (In Plain English)

Right now, when a patient books an appointment on `/book` and checks **"I agree to WhatsApp appointment notifications"**:
- WhatsApp sending is locked to **Phase 1 test-only mode** (blocked in production).
- Every message is sent through Meta's test sender (`WHATSAPP_TEST_PHONE_NUMBER_ID`) to a single hardcoded phone number (`WHATSAPP_TEST_RECIPIENT`) instead of the patient's own number.

**Goal of #71:**  
Let consented web bookings send WhatsApp confirmations to the **patient's own phone number** using the clinic's live Meta Business sender (`WHATSAPP_PHONE_NUMBER_ID`), while keeping a strict non-production safety override so local and preview testing never messages real patients by accident.

---

## 2. Scope

### In scope
- **Zero new environment variables** — uses the existing `WHATSAPP_TEST_RECIPIENT` + `WHATSAPP_PHONE_NUMBER_ID`:
  - **Dynamic mode** (`WHATSAPP_TEST_RECIPIENT` blank/unset): sends to the patient's own E.164 phone number via `WHATSAPP_PHONE_NUMBER_ID` (allowed in dev, preview, and production).
  - **Non-production safety override** (`WHATSAPP_TEST_RECIPIENT` set): redirects all sends to `WHATSAPP_TEST_RECIPIENT` in dev/test/preview; rejected (fail closed) if accidentally set in production.
- Decrypt the booking's saved phone number using the existing `BOOKING_DATA_KEY` contact-protection helper and validate E.164 format (`+countrycode`, 7–15 digits).
- Require a valid international E.164 phone number (`+countrycode`, 7–15 digits) right on `/book` and `/api/patient/bookings` whenever the patient checks WhatsApp notifications, while keeping the dispatch-time `INVALID_WHATSAPP_RECIPIENT` safety guard for any legacy database rows.
- Update `/book` consent wording to reflect live vs. test-only mode and show a helpful country-code format hint.
- Keep all Meta credentials server-side and all patient phone numbers redacted from logs and error messages.

### Out of scope
- Automated 24h & 2h pre-visit reminders and durable cron scheduling (tracked in **#82**).
- Multiple visit types/durations (tracked in **#83**).
- Guest / phone-first web booking without email OTP (tracked in **#84**).
- External Meta Business Manager account, sender, or template provisioning.

---

## 3. How Contact Encryption & Decryption Work Here

No new encryption is introduced by **#71** — it reuses the existing helper in `src/modules/booking/contact-protection.ts`:

1. **When a booking is saved:** `{ name, email, phone }` is encrypted once using **AES-256-GCM** with a key derived from `BOOKING_DATA_KEY`, a fresh random 12-byte IV, and the `appointment.id` bound as Authenticated Data (AAD), then stored in `appointments.contact_ciphertext`.
2. **When WhatsApp dispatches after commit:** The dispatcher reads `appointments.contact_ciphertext`, decrypts `{ name, email, phone }` in memory using `BOOKING_DATA_KEY` + `appointment.id`, validates the phone number, and passes it directly to Meta's API without ever logging it.

*(Note: `patient_auth.user` holds only login identity `email`/`name` for OTP lookup—not phone numbers—and relies on database encryption at rest and TLS in transit.)*

---

## 4. Technical Design

### Operating Modes (`src/modules/notifications/meta.ts`) — Zero New Env Vars

| `WHATSAPP_TEST_RECIPIENT` | Allowed Environments | Meta Sender ID | Recipient |
| :--- | :--- | :--- | :--- |
| **Blank / unset** *(Dynamic Phase 2)* | Dev, Test, Vercel Preview, **Production** | `WHATSAPP_PHONE_NUMBER_ID` | Patient's decrypted E.164 phone |
| **Set (`+countrycode`)** *(Safety override)* | Dev, Test, Vercel Preview *(Production rejected — fail closed)* | `WHATSAPP_TEST_PHONE_NUMBER_ID` (or `WHATSAPP_PHONE_NUMBER_ID`) | `WHATSAPP_TEST_RECIPIENT` |

### Step-by-Step Request Flow
1. **Booking transaction (`POST /api/patient/bookings`):** Unchanged. Commits the appointment (`contact_ciphertext`), consent record (`whatsapp_consents`), and pending `notifications` row (`channel = "whatsapp"`, `event = "booking_created"`).
2. **Post-response dispatcher (`src/modules/notifications/dispatch.ts`):** Runs outside the DB transaction. Reads `readWhatsAppConfig()`. When in `dynamic` mode without an active non-prod test override, passes a `recipientForAppointment` callback that decrypts `appointments.contact_ciphertext` using `createContactProtection(BOOKING_DATA_KEY)`.
3. **Delivery guard (`src/modules/notifications/delivery.ts`):**
   - Re-verifies active, non-withdrawn consent right before sending.
   - Resolves and checks E.164 format (`^\+[1-9]\d{6,14}$`).
   - Invalid/non-E.164 phone → marks notification `failed` with `INVALID_WHATSAPP_RECIPIENT` (`retryable: false`) without calling Meta.
   - Valid E.164 phone → strips the leading `+` and sends the approved template via `WHATSAPP_PHONE_NUMBER_ID`.
4. **Database & migrations:** **Zero schema changes and zero migrations required.**

### UI & Copy Updates
- `/book` (`page.tsx` → `booking-form.tsx`, `booking-details.tsx`, `booking-review.tsx`): Pass a safe server boolean (`whatsappTestRecipientOnly`) so live mode displays clean patient copy with a country-code hint (e.g., `+91 98765 43210`), while test/override mode keeps the *"test recipient only"* notice.
- `/admin/appointments` retry (`doctor-appointments.ts`): Keep retry checks aligned with both modes and make configuration error wording accurate in production as well as preview.

---

## 5. Files to Modify

1. `src/modules/notifications/meta.ts` — `test` vs. `dynamic` config parsing, production safety checks, E.164 validator, dynamic recipient routing.
2. `src/modules/notifications/delivery.ts` — resolve & E.164-validate phone for `booking_created`; mark invalid recipients as non-retryable `INVALID_WHATSAPP_RECIPIENT`.
3. `src/modules/notifications/dispatch.ts` — wire `createContactProtection` phone resolver in `createPostBookingWhatsApp` for `dynamic` mode.
4. `src/modules/booking/doctor-appointments.ts` — align staff retry availability check and error wording across both modes.
5. `src/app/book/page.tsx`, `booking-form.tsx`, `booking-details.tsx`, `booking-review.tsx` — live vs. test consent wording + country-code hint.
6. `.env.example` — document dynamic vs. non-production `WHATSAPP_TEST_RECIPIENT` behavior (zero new env vars).
7. `tests/unit/whatsapp.test.ts` & `tests/integration/notifications.test.ts` — unit & real-Postgres coverage for all new paths.

---

## 6. Verification Plan

- `pnpm lint`
- `pnpm typecheck`
- `pnpm test` (unit suite)
- `pnpm test:integration` (real embedded PostgreSQL integration suite)
- `pnpm build` (Next.js webpack production build)
