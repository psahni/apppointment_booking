# WhatsApp Permanent Access Token Setup

## Why this is needed

The access token shown on Meta's **WhatsApp → API Setup / Try it out** screen is a **temporary 24-hour token**. Once it expires, inbound replies and outbound confirmations fail with `HTTP 401` (`META_190`), and the admin pages (`/admin/workspace`, `/admin/appointments`) display the expired-token warning banner.

To keep WhatsApp working persistently in **Vercel Preview** (and local development), generate a **never-expiring System User token** in Meta Business Settings.

---

## Step 1: Create a System User in Meta Business Settings

1. Open [Meta Business Settings](https://business.facebook.com/settings) → **Users** → **System Users**.
2. Click **Add**, name the user (e.g., `nuvortiq-whatsapp-bot`), and select the **Admin** role.
3. Click **Create System User**.

---

## Step 2: Assign the App and WhatsApp Account

1. On **Users → System Users**, select your System User and click **Assign Assets**.
2. Assign **both** assets with **Full control**:
   - **Apps** → select your Meta App (e.g., `AI Digest`) → toggle **Full control (Manage app)** **ON**.
   - **WhatsApp Accounts** → select your WhatsApp Business Account (WABA) → toggle **Full control (Manage WhatsApp Business Account)** **ON**.
3. Click **Save Changes**.
4. **Refresh the browser tab (`Cmd + R`)** before generating the token (see Troubleshooting below).

---

## Step 3: Generate the Permanent Token

1. With the System User selected, click **Generate token**.
2. Select your Meta App (`AI Digest`).
3. Set **Token expiration** to **Never**.
4. Select these permissions:
   - `whatsapp_business_messaging`
   - `whatsapp_business_management`
5. Click **Generate token** and copy it immediately (Meta only displays it once).

---

## Step 4: Save to Vercel Preview (and Local `.env.local`)

1. Open **Vercel Dashboard → Project → Settings → Environment Variables**.
2. Update `WHATSAPP_ACCESS_TOKEN` for the **Preview** environment:
   - Paste only the **raw token** (no `Bearer ` prefix, no leading/trailing spaces or newlines).
3. **Redeploy** the Preview deployment in Vercel (**Deployments → Redeploy**). Existing deployments keep their previous environment snapshot until redeployed.
4. *(Optional)* Update `WHATSAPP_ACCESS_TOKEN` in local `.env.local` and restart `pnpm dev` so local tests also use the permanent token.

---

## Step 5: Verify the Token

- **Read-only Graph API check** (local, does not send a message or print the token): run section 1 of `tests/scenarios/3-diagnostics/system-whatsapp-token-and-webhook.md` and confirm `Token is VALID` (HTTP 200).
- **Live Preview check:** Send `Hi` from your verified test recipient to Meta's test sender. Confirm you receive the **"Welcome to Nuvortiq Clinic"** menu and that any expired-token warning banner on `/admin/workspace` and `/admin/appointments` clears.

---

## Troubleshooting

### "No permissions available — Assign an app role to the system user, or select another app to continue"
1. **Refresh the browser page (`Cmd + R`)** after clicking **Assign Assets → Save Changes**. Meta Business Settings frequently caches the previous asset state in the Generate Token modal until the page is reloaded.
2. **Verify from the App side:** Go to **Accounts → Apps → [Your App]** and check that the System User is listed under **System users** with **Full control (Manage app)** enabled.
3. **Check Business Portfolio ownership:** In Meta for Developers → **App settings → Basic**, confirm the app's **Business portfolio** matches the Business Portfolio where the System User was created.
