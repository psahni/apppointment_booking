# WhatsApp Preview debugging

## Incident summary

On 2 December 2026, Preview could reply to inbound WhatsApp messages only after the access token was regenerated, but appointment confirmations initially failed. A consented, future synthetic appointment was eventually used to verify delivery: the latest Preview retry returned HTTP 200 and the `hello_world` message arrived at the fixed test recipient.

## What failed

- The inbound `Hi` flow first failed when Meta returned HTTP 401, error code 190. That indicates an invalid or expired access token. Regenerating the token and deploying it to Preview restored the conversation reply.
- Booking confirmations use a separate Phase 1 test-sender configuration: `WHATSAPP_ENABLED`, `WHATSAPP_TEST_PHONE_NUMBER_ID`, `WHATSAPP_TEST_RECIPIENT`, and template settings. Vercel recorded `WHATSAPP_CONFIGURATION_INVALID` for a booking send and HTTP 409 for notification retries. The app rejected configuration before making the booking-notification request to Meta.
- The logs and masked Vercel values did not identify which exact setting failed validation. The screenshots later confirmed that `WHATSAPP_ENABLED=true` and the test sender ID was numeric. The final Preview deployment followed, and the retry succeeded. Therefore the exact invalid value cannot be stated with confidence.
- Consent was not the cause. The booking form showed the WhatsApp opt-in selected, and the admin list showed the confirmation queued. The app only queues booking confirmations when consent is true; withdrawal suppresses a pending notice.
- The first appointment shown during debugging had already started. Booking confirmations for started appointments are suppressed, so a future appointment was needed for a valid send test.

## Resolution

1. Regenerate an invalid or expired Meta access token and update `WHATSAPP_ACCESS_TOKEN` in Vercel Preview. Store only the raw token, without a `Bearer ` prefix or whitespace.
2. Check the booking test-sender settings in Preview: `WHATSAPP_ENABLED=true`; a numeric Meta **test sender Phone Number ID**; the fixed, pre-verified recipient in international format; a valid template name/language; and `WHATSAPP_TEMPLATE_MODE` set to `no_parameters` or `appointment`.
3. Redeploy Preview after changing environment variables. Existing deployments keep their original environment snapshot.
4. Test with a future synthetic appointment and explicit WhatsApp consent. Retry a queued/failed confirmation once if needed, then inspect the notification status and Vercel logs.

The test used `hello_world` in `no_parameters` mode. This verifies test-sender delivery but does not include appointment details. Appointment details require an approved template configured with `WHATSAPP_TEMPLATE_MODE=appointment`. Phase 1 sends to the fixed test recipient, not the phone number on the appointment.

## Diagnostic limitation

The configuration parser reports a generic `WHATSAPP_CONFIGURATION_INVALID` code and does not log the failing variable name. Vercel also masks Secret values and `vercel env pull` cannot retrieve them. When this recurs, verify the current Preview values, redeploy, and correlate a fresh retry request with the resulting notification status. Do not infer the exact bad variable from the generic error alone.
