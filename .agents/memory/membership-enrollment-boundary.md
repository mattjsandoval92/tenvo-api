---
name: Membership enrollment boundary
description: Defines which product surface may originate a membership.
---

Memberships must originate through signup in the customer-facing tenant app. Staff and tenant operations dashboards may view memberships and perform approved operational actions, but must not create, issue, enroll, or comp memberships.

**Why:** The user explicitly established tenant-app signup as the only enrollment source, keeping member consent, plan selection, and payment or free-plan activation in one customer-controlled flow.

**How to apply:** Do not add staff-side membership creation endpoints or controls. New enrollment paths belong in tenant apps and should call the shared API using the tenant context.