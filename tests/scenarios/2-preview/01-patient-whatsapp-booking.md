# Scenario: Preview WhatsApp Booking Entry & Inbound Sign in with WhatsApp (#84)

- **Name:** `preview-whatsapp-booking`
- **Channel:** Public Web (`/`, `/login`) + Preview Auth API (`/api/auth/patient/whatsapp/*`) + Neon Preview DB
- **Target:** Vercel Preview (`vercel-preview`) + Neon Preview DB (`.local/.neon-preview.env`)

## About
Verifies the live **#84 (Book on WhatsApp + Inbound Sign in with WhatsApp)** surfaces and security boundaries on Vercel Preview in a real headless Chromium browser without sending unsolicited live WhatsApp messages:

1. **Logged-out Home page (`/`):** Confirms the green WhatsApp icon + **Book on WhatsApp** link (`https://wa.me/<clinic-digits>?text=book`) is visible without signing in.
2. **Website sign-in (`/login?next=/book`):** Confirms the **"Sign in to book"** heading, **"Book directly on WhatsApp"** link, and **"Sign in with WhatsApp"** button.
3. **Challenge handshake & cross-browser protection:** Clicks **Sign in with WhatsApp**, verifies the dynamic 8-char `LOGIN <CODE>`, `Open WhatsApp` `wa.me` link, desktop QR SVG, and HttpOnly `nuvortiq-wa-login` cookie; confirms the originating browser polls `pending` while a separate browser context receives `expired` (cannot hijack the challenge).
4. **Placeholder guard & Neon Preview cleanup:** Confirms `@whatsapp.local` email OTP is rejected with `403`, verifies the `pending` challenge exists in Neon Preview `whatsapp_login_challenges` (hashed only), and cleans up that synthetic challenge row.

*(Optional manual live-phone check: tap **Book on WhatsApp** on your phone to book without email OTP, tap the `/appointments` link in the reply, and tap **Sign in with WhatsApp** to verify live Meta webhook delivery.)*

## Preconditions
- `vercel-preview` is deployed with `WHATSAPP_CONVERSATION_ENABLED=true` and `WHATSAPP_PUBLIC_NUMBER` set in Vercel Preview env vars.
- `.local/.neon-preview.env` has `MIGRATION_DATABASE_URL` pointing to Neon Preview (with migration `0025` applied).

## Run
```sh
node scripts/scenarios/preview-whatsapp-booking.mjs
```

## Pass Criteria
- Home page (`/`) renders **Book on WhatsApp** (`https://wa.me/<digits>?text=book`) for logged-out visitors.
- `/login?next=/book` renders **Sign in to book**, **Book directly on WhatsApp**, and **Sign in with WhatsApp** (QR SVG + dynamic `LOGIN <CODE>` + HttpOnly cookie).
- Originating browser polls `pending`; separate browser context polls `expired`; `@whatsapp.local` email OTP returns `403`.
- Synthetic `pending` challenge is verified in Neon Preview and cleaned up afterward.
