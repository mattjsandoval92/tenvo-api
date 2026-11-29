---
name: Square Loyalty in-app enrollment
description: Rules for member self-enrollment into a restaurant's Square Loyalty program (pilot testers only).
---
- Always search first; create only after a complete (no remaining cursor) successful search finds nothing. An account found by search is "linked", even if our earlier create probably made it; "created" only when our own create response was confirmed.
- The Square idempotency key comes from a durable per-member operation row, reset only when merchant, program or verified phone changes. No client idempotency header.
- Uncertain create outcomes (timeout, 5xx, 400 "already enrolled" from a cashier race) re-search and otherwise stay pending (202); never report failure while uncertain.
- Send Square only program_id + phone mapping. Never touch Customers API, marketing prefs or enrollment timestamps; in-app confirmation is not Square SMS consent.
- Cache keys, channel tokens and webhook streams are bound to merchant (+ authorization generation / phone digest) so another seller's data can never be served.
**Why:** user required no cross-restaurant points on Hammer Burger accounts, no duplicate accounts, and no consent side effects.
**How to apply:** any future write to Square Loyalty from members must follow the same search-before-write and seller binding.
- Dev DB has tables outside the drizzle schema, so `drizzle-kit push` prompts interactively (rename vs create); add new tables with explicit SQL in dev instead.
