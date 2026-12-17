# Nuvortiq Smart Booking — Product Roadmap (Version 2)

_Created: 2026-12-16 | Focus: Fastest path from working MVP to paying solo-clinic clients._

**Target Beachhead:** Independent solo specialist clinics (1 doctor + 1–2 staff; e.g., dermatologists, dentists, physios, skin clinics, therapists) sold as a **Done-For-You Branded Clinic + WhatsApp Booking Assistant**.

---

## Phase 1 — Unlock Paid Clients (Build These First)

### 1. Automated 24h & 2h Visit Reminders (WhatsApp + Email) + Dynamic Patient WhatsApp
- **Why #1:** The #1 ROI feature. Automated reminders cut no-shows by 30–60% and make the product pay for itself immediately.
- **Scope:** Move outbound web-booking WhatsApp off the fixed test recipient to dynamic patient recipients, add durable background scheduling/dispatch, and send automated 24h and 2h reminders (with optional Confirm/Cancel reply in WhatsApp).

### 2. Multiple Visit Types / Services
- **Why #2:** Real specialists rarely have one fixed slot length (e.g., *New Consultation 30m*, *Follow-up 15m*, *Procedure 45m*).
- **Scope:** Configurable visit types with name, duration, and optional fee display—supported in both `/book` and WhatsApp conversational booking. Build before guest checkout and payments to avoid rework.

### 3. Frictionless Guest Web Booking (No Mandatory Email OTP to Book)
- **Why #3:** Forcing patients to verify an email code just to book causes heavy mobile drop-off.
- **Scope:** Let patients pick service → pick slot → enter name & phone (+ optional email) → confirm immediately. Send a private WhatsApp/email manage link to view or cancel the visit.

> **Go-to-Market Gate:** Stop after #1–#3 and onboard **2–3 solo clinics for a 60-day free pilot** to collect real before/after no-show proof before building Phases 2 and 3.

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
