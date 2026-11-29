---
name: Square rate limits on live loyalty reads
description: How Square 429s must be handled for member/owner loyalty reads and connection refresh.
---

Live Hammer Burger Square returned 429 on loyalty events search during a read-only check (2026-11-29). A 429 must never hide a confirmed balance, never be shown as "no history/no rewards", and never mark the seller connection broken.

**Why:** User requirement — show confirmed balance/rewards, explicitly mark unavailable history, respect Retry-After, avoid repeat reads, never invent points. Previously a refresh hitting a provider error set status to error, which would disable the pilot.

**How to apply:** History/rewards reads are optional sections with explicit `*Status: "temporarily_unavailable"`; a seller-token cooldown blocks further Square calls until Retry-After; member snapshots are cached briefly keyed by the webhook cursor; a rate-limited refresh only records last_error. Avoid ad-hoc live probes that burn the seller's rate budget.
