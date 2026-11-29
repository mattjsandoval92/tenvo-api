---
name: Live Square Loyalty pilot gate
description: Member access to live Square Loyalty is gated by an owner-managed per-restaurant pilot list; default off.
---

Members only see live Square Loyalty when the restaurant's pilot is on AND they are on its tester list. Default is off with an empty list. Only owners or platform admins with the restaurant selected manage it. The user is supplying the Hammer Burger tester list; do not add testers or turn the pilot on yourself.

**Why:** The user required live pilot access disabled for unspecified members, with Kevin's OAuth, rules, balances, payments and memberships untouched. Before this gate existed, any verified member could read the live endpoint.

**How to apply:** Never call Square for ineligible members. Re-check eligibility on stream connect and on every poll. There are no member write actions; earning and redemption stay at the Square POS. Publishing needs explicit user approval after integration verification.
