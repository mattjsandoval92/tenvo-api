---
name: Square seller connection boundary
description: Product and security boundaries for restaurant-owned Square authorization versus memberships and rewards rollout.
---

Square seller connection setup is independent of Stripe club billing and the membership-only mobile release. A connected Square account must never be described as activating Tenvo member rewards. Square Loyalty program settings remain managed in Square.

**Why:** The user explicitly requested owner-dashboard seller authorization in advance of a separate member rewards rollout, without changing paid memberships, entitlements, existing member records or tenant mode.

**How to apply:** Keep connection controls available to authorized owners or selected-tenant platform admins even in membership-only mode. Do not expose account authorization to managers/staff. Isolate each restaurant and each sandbox/production environment; do not substitute a single workspace seller account. Do not request payment-creation permissions or perform payment/points transactions as part of connection setup. Future real-seller acceptance, production secrets and publication require separate user authorization.

Square Loyalty webhooks are invalidations, not balance transactions. Persist only metadata needed for deduplication, tenant/account scoping and replay cursors; always re-read the current balance and history from Square. Native reads and update streams must derive the member and tenant from the authenticated session.

**Why:** The user requires Square to remain authoritative and prohibits awarding points from webhook deltas or exposing another member's account.

**How to apply:** For future Square event work, never calculate or persist a Tenvo points balance from a webhook. Re-fetch Square state after a verified event, and bind every member snapshot/stream to the authenticated member and tenant.

Use the separate **Tenvo Loyalty** Square Developer application under **TapPass LLC**, not another Square application. The user confirmed that its sandbox and production callbacks on `tenvo.app` are already registered.

**Why:** The user selected this application for Tenvo seller authorization and prohibited overwriting another application's callbacks.

**How to apply:** Keep the registered callback origin unchanged during preview work. Development settings pointed at `tenvo.app` prepare the production-origin flow; they do not establish a working preview-origin OAuth round trip.

The Hammer Burger pilot may display its existing Square Loyalty rules and
confirmed balances after Sandbox tests. Preserve the existing owner OAuth
connection, program rules and real balances; do not perform live transactions.

**Why:** The user authorized pilot readiness work with these explicit boundaries.

**How to apply:** Use existing read-only owner/member paths and verified member
mapping. Do not interpret pilot readiness as permission to reconnect OAuth,
change program settings, award/redeem points or publish without approval.
