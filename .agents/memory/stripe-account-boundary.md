---
name: Tenvo Stripe account boundary
description: Confirm the dedicated TapPass account before configuring Tenvo billing.
---

TapPass is the dedicated Stripe account for Tenvo's future branding. Confirm
that configured credentials belong to the explicitly selected TapPass
environment before using them. In production, use Replit's verified Stripe
connector and remove the Stripe SDK's placeholder Authorization header before
proxying; in development, continue using the separate explicit TapPass sandbox
key. Do not substitute an unrelated account or fall back between environments.

**Why:** The user confirmed this account ownership boundary and explicitly
required reporting missing or mismatched credentials instead of substitution.
The user also confirmed that Replit Manage Stripe provisions its own sandbox,
not the externally selected TapPass sandbox. The production connector was
verified against TapPass, and the SDK proxy fetch merges caller headers after
Replit identity headers, so forwarding a Stripe SDK Authorization header would
cross the managed-credential boundary.

**How to apply:** Verify account identity before reading or modifying its
connected merchants, mapping prices, or exercising billing. Restrict the live
transport to the Stripe API origin, strip Authorization before connector
proxying, and verify the TapPass platform account on each client. Product names
and account IDs supplied in a conversation are not proof that the workspace
has credentials for that account.