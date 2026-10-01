---
name: Tenvo Stripe account boundary
description: Confirm the dedicated TapPass account before configuring Tenvo billing.
---

TapPass is the dedicated Stripe account for Tenvo's future branding. Confirm
that configured credentials belong to the explicitly selected TapPass
environment before using them. Do not substitute an unrelated account.

**Why:** The user confirmed this account ownership boundary and explicitly
required reporting missing or mismatched credentials instead of substitution.
The user also confirmed that Replit Manage Stripe provisions its own sandbox,
not the externally selected TapPass sandbox. Connecting that managed sandbox
does not establish authorization for TapPass.

**How to apply:** Verify account identity before reading or modifying its
connected merchants, mapping prices, or exercising billing. Product names and
account IDs supplied in a conversation are not proof that the workspace has
credentials for that account.