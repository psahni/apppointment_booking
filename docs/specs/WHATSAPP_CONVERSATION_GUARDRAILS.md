# WhatsApp Conversational Booking & In-Chat Cancellation Guardrails

## Intent
Make the clinic's WhatsApp booking and cancellation assistant safe, predictable, and easy to use—preventing accidental bookings or cancellations, clarifying vague dates and partial time choices, communicating clinic cancellation rules honestly, and handing off calmly to the front desk when a patient gets stuck.

## How It Works (Plain-Language Overview)

Think of the WhatsApp assistant like a **front-desk receptionist following a checklist** with every patient.

### Conversation State Machine
Because WhatsApp is a stream of individual messages, the assistant remembers **which step of the checklist each patient is currently on**—for example:
1. Main menu
2. Giving their name and email
3. Picking a date
4. Picking a time
5. Confirming the final booking (or confirming a cancellation)

That way, when a patient replies `"tomorrow"` or taps a button, the assistant knows which question they are answering and what step comes next.

### Guardrails (Safety Rails)
Guardrails keep the checklist from going off track:
- **Never act without a final "Yes":** The assistant never books or cancels an appointment until the patient sees the exact date and time and taps the final confirmation button.
- **Ignore old button taps:** If a patient scrolls up and accidentally taps an old button from an earlier message, the assistant politely ignores it instead of jumping steps or corrupting the booking.
- **Ask instead of guessing:** If a patient writes something unclear like `"next Friday"`, `"this evening"`, or `"morning"`, the assistant shows real open choices and waits for them to pick one.
- **Be honest about clinic rules:** If a patient is cancelling less than 2 hours before their visit, already has a visit on that day, or is in the 3-hour wait after two cancellations, the assistant explains that exact rule clearly instead of saying the time is unavailable.
- **Hand over to a human when stuck:** If the assistant still cannot understand the patient after two tries, it calmly explains what can be done in chat and shares the clinic's phone number and email so the front desk can help.

## Out of Scope
- Patients still cancel and book a new time rather than rescheduling directly in WhatsApp; direct rescheduling remains a clinic staff and doctor capability.

## Reference
- Implemented in PR #76 (`feat/whatsapp-conversation-guardrails`).
