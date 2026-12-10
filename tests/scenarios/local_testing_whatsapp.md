# Local WhatsApp Testing Scenarios

Quick terminal commands for testing Meta WhatsApp integration against a local `pnpm dev` server (`http://localhost:3000`) using values from ignored `.env.local`.

**Prerequisites:**
- Local PostgreSQL running (`pnpm db:local`) with migrations applied (`pnpm db:migrate`).
- Local app running (`pnpm dev`).
- `WHATSAPP_CONVERSATION_ENABLED=true`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_API_VERSION`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, and `WHATSAPP_TEST_RECIPIENT` set in `.env.local`.

---

## 1. Check if `WHATSAPP_ACCESS_TOKEN` is valid (read-only)

Calls Meta's Graph API to inspect your configured sender phone number without sending any WhatsApp message or printing your token.

```sh
node --env-file=.env.local -e '
const id = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.WHATSAPP_TEST_PHONE_NUMBER_ID;
const url = `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION}/${id}?fields=display_phone_number,verified_name,quality_rating`;
fetch(url, { headers: { Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}` } })
  .then(async (r) => {
    const body = await r.json().catch(() => null);
    console.log(r.ok ? "Token is VALID:" : "Token FAILED (HTTP " + r.status + "):", body?.error ? { code: body.error.code, subcode: body.error.error_subcode, message: body.error.message } : body);
  });
'
```

**What to expect:**
- **HTTP 200 (`Token is VALID`)**: Token works and returns your Meta sender's `display_phone_number` and `verified_name`.
- **HTTP 401 (`code: 190`)**: Token is expired or revoked — regenerate `WHATSAPP_ACCESS_TOKEN` in Meta (a permanent System User token is recommended), update `.env.local`, and restart `pnpm dev`.

---

## 2. Simulate an inbound `"Hi"` with a synthetic number (no real recipient)

Sends a properly signed Meta webhook payload to `http://localhost:3000/api/webhooks/whatsapp` using a synthetic phone number (`919876543210`). Useful for testing webhook signature verification and reproducing `META_190` / expired-token admin banner behavior locally without needing an HTTPS tunnel.

```sh
node --env-file=.env.local -e '
const crypto = require("crypto");
const payload = JSON.stringify({object:"whatsapp_business_account",entry:[{changes:[{field:"messages",value:{messages:[{id:"wamid.local."+Date.now(),from:"919876543210",text:{body:"Hi"}}]}}]}]});
const sig = crypto.createHmac("sha256", process.env.WHATSAPP_APP_SECRET).update(payload).digest("hex");
fetch("http://localhost:3000/api/webhooks/whatsapp", {
  method: "POST",
  headers: {"Content-Type":"application/json","X-Hub-Signature-256":"sha256="+sig},
  body: payload
}).then(async r => console.log(r.status, await r.text()));
'
```

**What to expect:**
- If `WHATSAPP_ACCESS_TOKEN` is expired, the local app logs a `failed` (`META_190`) row in `whatsapp_reply_events` and displays the **WhatsApp access token expired** warning banner on `/admin/workspace` and `/admin/appointments` (admin-only).
- If `WHATSAPP_ACCESS_TOKEN` is valid, Meta will reject delivery to the unverified synthetic number (not in your Meta test-recipient allowlist), so no real WhatsApp message is sent.

---

## 3. Simulate an inbound `"Hi"` using your configured `WHATSAPP_TEST_RECIPIENT`

Reads your pre-verified test recipient from `WHATSAPP_TEST_RECIPIENT` in `.env.local` (strips `+` and `-` to match Meta's webhook format) and sends a signed `"Hi"` to your local webhook.

```sh
node --env-file=.env.local -e '
const crypto = require("crypto");
const from = process.env.WHATSAPP_TEST_RECIPIENT.replace(/\D/g, "");
const payload = JSON.stringify({object:"whatsapp_business_account",entry:[{changes:[{field:"messages",value:{messages:[{id:"wamid.local."+Date.now(),from,text:{body:"Hi"}}]}}]}]});
const sig = crypto.createHmac("sha256", process.env.WHATSAPP_APP_SECRET).update(payload).digest("hex");
fetch("http://localhost:3000/api/webhooks/whatsapp", {
  method: "POST",
  headers: {"Content-Type":"application/json","X-Hub-Signature-256":"sha256="+sig},
  body: payload
}).then(async r => console.log(r.status, await r.text()));
'
```

**What to expect:**
- With a **valid** token and your number in Meta's allowed test-recipient list, you will receive the **"Welcome to Nuvortiq Clinic"** interactive buttons on WhatsApp, an `accepted` row is logged to `whatsapp_reply_events`, and any expired-token warning banner on `/admin/workspace` and `/admin/appointments` clears automatically.
- With an **expired** token, a `failed` (`META_190`) row is logged to `whatsapp_reply_events` and the admin warning banner appears immediately on refresh.
