---
name: Cold Beer Tracker product boundary
description: User-required separation from Hammer Burger and undecided partner commercial rules.
---

Cold Beer Tracker is a separate Tenvo business. Preserve Hammer Burger's existing behavior, production data, secrets, billing and launch. Development must use disposable synthetic databases, not the shared preview database or copied customer records. Do not publish without a later explicit request.

**Why:** The user explicitly required an isolated backend build while keeping Hammer Burger entirely unchanged.

**How to apply:** Keep new capabilities tenant-specific and verify existing membership/Hammer paths using synthetic fixtures. Do not treat an isolated preview as production readiness or permission to stage schemas in managed development.

Rated directory bars are not automatically club partners. Partners belong to the Cold Beer Tracker network; do not implicitly connect independently owned Tenvo tenants. Real allowance, reset and settlement rules remain undecided; configuration examples are not commercial commitments and payouts are excluded.

**Why:** The user separated directory inclusion from explicit partner enrollment and prohibited inventing or activating real offers.

**How to apply:** Require explicit enrollment and owner-confirmed commercial decisions before any live offer. Keep test/example configurations clearly synthetic.

The local mobile design is a separate preview, not a connected client.

**Why:** The user explicitly excluded mobile design changes and claims of mobile integration from the backend work.

**How to apply:** Do not alter or claim connection of that design when working on backend or owner dashboard capabilities.

**Update 2026-12-02 (user decision):** Cold Beer Tracker is now a per-business feature rather than a sandbox-only module. The user approved switching on the directory (and optionally community) for a real Cold Beer business so its owner can manage bars and readings. Availability is controlled by enrolment plus `features.coldBeer` on the tenant; see `artifacts/api-server/src/cbt/README.md`.

**Why:** The client needs to manage live bars, temperatures, events and updates for the Cold Beer app.

**How to apply:** Keep everything above about Hammer Burger, partners and offers. Offers and the store remain sandbox-only and cannot be enabled for a real business. Do not reintroduce environment or slug checks as the availability gate. Publishing is still the user's explicit step.
