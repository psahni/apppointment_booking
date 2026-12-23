---
name: run-scenario
description: Executes a documented test scenario from tests/scenarios/ by name (e.g. "run-scenario preview-web-booking-whatsapp-notice" or "run-scenario list") and reports a concise PASS/FAIL verification summary.
---

# Run Scenario Skill

Use this skill whenever the user invokes `/run-scenario <name>`, `run-scenario <name>`, or asks to run or list test scenarios in `tests/scenarios/`.

## Procedure

1. **Resolve the scenario:**
   - If the user passed `list` or no scenario name, read `tests/scenarios/README.md` (and check for any unlisted `*.md` scenario files recursively under `tests/scenarios/`, excluding `README.md`) and present the scenarios grouped by folder (`1-local/`, `2-preview/`, `3-diagnostics/`) in recommended execution order, then stop.
   - Otherwise, search recursively under `tests/scenarios/**/*.md` (excluding `README.md`) and match `<name>` case-insensitively (allowing `-` or `_`) against either the filename (with or without leading `01-` order prefix) or the scenario's `- **Name:**` metadata field (e.g., `preview-whatsapp-booking` or `01-patient-whatsapp-booking`). If no match is found, list the grouped scenarios and ask which one to run.

2. **Read the scenario doc:**
   - Read the matched markdown file under `tests/scenarios/` to confirm target environment, preconditions, command(s), and pass criteria.

3. **Execute safely:**
   - Run the scenario's documented command/script from the repository root.
   - Never print secrets, access tokens, or database connection strings in logs or replies.
   - For preview/remote scenarios, only use synthetic patient details and pre-authorized demo/test accounts.

4. **Report result concisely:**
   - State **PASS** or **FAIL**.
   - Show only key evidence (e.g., booked slot, notification channel statuses, error codes if any) and next action if failed.
