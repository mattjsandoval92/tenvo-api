---
name: Square seller connection boundary
description: Product and security boundaries for restaurant-owned Square authorization versus memberships and rewards rollout.
---

Square seller connection setup is independent of Stripe club billing and the membership-only mobile release. A connected Square account must never be described as activating Tenvo member rewards. Square Loyalty program settings remain managed in Square.

**Why:** The user explicitly requested owner-dashboard seller authorization in advance of a separate member rewards rollout, without changing paid memberships, entitlements, existing member records or tenant mode.

**How to apply:** Keep connection controls available to authorized owners or selected-tenant platform admins even in membership-only mode. Do not expose account authorization to managers/staff. Isolate each restaurant and each sandbox/production environment; do not substitute a single workspace seller account. Do not request payment-creation permissions or perform payment/points transactions as part of connection setup. Future real-seller acceptance, production secrets and publication require separate user authorization.
