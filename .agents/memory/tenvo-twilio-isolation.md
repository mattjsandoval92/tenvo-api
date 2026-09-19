---
name: Tenvo Twilio isolation
description: Credential and permission boundary between Tenvo Verify and Resident Market’s shared Twilio integration.
---

Tenvo must authenticate to Twilio Verify with app-specific restricted credentials. Do not reuse, repair, replace, or modify the shared Twilio integration used by Resident Market.

**Why:** The products require separate credential scope and change control. Tenvo needs only Verify service read, verification creation, and verification-check creation.

**How to apply:** Keep SMS behind an explicit readiness flag. Validate credentials by reading Tenvo’s Verify service and checking its returned account and service IDs; do not require Twilio account-management access.