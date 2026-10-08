---
name: Multi-tenant Stripe billing
description: Tenvo processes billing for multiple tenant merchants, with Hammer Burger as the first live account.
---

Live payment operations and webhook events must resolve the merchant through a uniquely verified connected-account mapping for that tenant. Reject unmapped or ambiguous connected accounts; do not treat Hammer Burger as the global allowlist.

**Why:** The user clarified that Hammer Burger is Tenvo's first live merchant, not its only merchant, and requested tenant-resolved billing.

**How to apply:** When changing checkout, subscription management, billing webhooks, or merchant setup, preserve tenant-specific account validation and keep Hammer-specific product/price constraints scoped to Hammer Burger.

The user has approved all three existing Hammer Burger paid club tiers for live availability. This approval is specific to those existing tiers and does not authorize changing their verified price mappings or creating payments.

**Why:** The user explicitly approved all three tiers live while instructing that mappings remain unchanged and no charge be created.

**How to apply:** Treat plan activation as catalog availability only. Preserve the existing price mappings and do not initiate checkout, subscriptions, or charges unless separately requested.
