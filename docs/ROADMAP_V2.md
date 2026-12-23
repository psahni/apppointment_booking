# Nuvortiq Smart Booking — Product Roadmap (Version 2)

_Created: 2026-12-16 | Updated: 2026-12-23 | Focus: Fastest path from working MVP to paying solo-clinic clients._

**Target Beachhead:** Independent solo specialist clinics (1 doctor + 1–2 staff; e.g., dermatologists, dentists, physios, skin clinics, therapists) sold as a **Done-For-You Branded Clinic + WhatsApp Booking Assistant**.

---

## Phase 1 — Unlock Paid Clients *(Completed & Verified on `main`)*

### 1. Automated 24h & 2h Visit Reminders (WhatsApp + Email) + Dynamic Patient WhatsApp — **Done (`#71`, `#82`)**
- **Why #1:** The #1 ROI feature. Automated reminders cut no-shows by 30–60% and make the product pay for itself immediately.
- **Delivered:** Dynamic patient WhatsApp delivery (`#71`), durable PostgreSQL `scheduled_send_at` scheduling with GitHub Actions Cron dispatch (`notifications-cron.yml`), automated 24h and 2h WhatsApp/email reminders with Confirm/Cancel replies, and cancel/reschedule suppression (`#82`).

### 2. Multiple Visit Types / Services — **Done (`#83`)**
- **Why #2:** Real specialists rarely have one fixed slot length (e.g., *New Consultation 30m*, *Follow-up 15m*, *Procedure 45m*).
- **Delivered:** Configurable visit types (`visit_types`, migration `0024`) with name, duration, and optional fee display label — supported across `/admin/settings`, `/book`, `/admin/book`, and WhatsApp chat booking on a smart 15-minute start grid with snapshotted visit rules.

### 3. Phone-First WhatsApp Booking & Inbound "Sign in with WhatsApp" — **Done (`#84`)**
- **Why #3:** Forcing mobile patients through an email OTP wall before booking causes heavy drop-off, while SMS OTPs add per-message cost and friction.
- **Delivered:** Logged-out **Book on WhatsApp** button on the home page, phone-first WhatsApp booking with zero email OTP (returning WhatsApp patients skip re-entering their name and jump straight to slots), confirmation links to `/appointments`, and password-free **"Sign in with WhatsApp"** (`wa.me` + QR → `LOGIN <CODE>` webhook → `HttpOnly` cookie-bound browser polling) with zero SMS cost (`0025_whatsapp_phone_auth.sql`).

> **Current Stage — Go-to-Market Pilot Gate:** Phase 1 is complete on `main`. Next step is onboarding **2–3 solo clinics for a 60-day pilot** to collect real before/after no-show proof before building Phases 2 and 3.

---

## Phase 2 — Make Doctors Love It & Stay

### 4. Auto Google Review Request on WhatsApp (after `Completed`)
- **Why #4:** Small build, huge sales appeal. Trigger a polite WhatsApp message with the clinic's Google Maps review link ~2 hours after staff marks an appointment `Completed`.

### 5. Patient Directory / Quick Search + "Reason for Visit" Note
- **Why #5:** Lets receptionists search any patient by name/phone when they call (showing past visits and no-show count), and gives the doctor a 1-line patient note before the visit.

### 6. Google Calendar Sync
- **Why #6:** Sync clinic bookings to the doctor's Google Calendar and block personal events so the doctor never has to check two calendars.

---

## Phase 3 — Charge More & Lock In Retention

### 7. Booking Deposits / Consultation Payments (UPI / Razorpay / Stripe)
- **Why #7:** Collecting a small deposit or full consultation fee drops no-shows to near zero and unlocks a higher-priced tier.

### 8. Cancellation Waitlist Backfill + Monthly ROI Summary
- **Why #8:** Auto-notify 3–5 waitlisted patients via WhatsApp when a slot opens, and display a simple monthly ROI card (*after-hours bookings captured, slots refilled, no-show trend*) to prevent churn.

---

## Explicitly Out of Scope for V2
- Full EHR / clinical charting / prescriptions / insurance billing
- Self-serve multi-tenant SaaS billing & automated onboarding
- Native iOS / Android apps
