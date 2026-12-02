---
name: Square rate limits on live loyalty reads
description: How Square 429s must be handled for member/owner loyalty reads and connection refresh.
---

Live Hammer Burger Square returned 429 on loyalty events search during a read-only check (2026-11-29). A 429 must never hide a confirmed balance, never be shown as "no history/no rewards", and never mark the seller connection broken.

**Why:** User requirement — show confirmed balance/rewards, explicitly mark unavailable history, respect Retry-After, avoid repeat reads, never invent points. Previously a refresh hitting a provider error set status to error, which would disable the pilot.

**How to apply:** History/rewards reads are optional sections with explicit `*Status: "temporarily_unavailable"`; a seller-token cooldown blocks further Square calls until Retry-After; a rate-limited refresh only records last_error. Avoid ad-hoc live probes that burn the seller's rate budget.

## Seller verification reuse
- Square's token-status check is tightly rate limited; a successful seller verification is reused ≤60s, keyed by env, restaurant, merchant, generation, app and token digest.
- Never cache failures; any authorization/permission error on the token, and any reconnect/refresh/disconnect, drops reuse. Eligibility and stored-connection checks still run every request.
**Why:** a production pilot tester saw "isn't available" because closely spaced reads each repeated token-status and tripped Square's 429.
**How to apply:** new Square read paths must go through the verified-seller helper, not call the raw snapshot directly.

## Classification and call ordering
- Only HTTP 429 or Square's `RATE_LIMITED` code is a rate limit; a 5xx (even with Retry-After) is a temporary provider failure and must not start a backoff.
- Run the member account search alone, before optional calls (promotions). Live production search with the verified phone returned 200 `{}` when issued alone, while it had been reported limited when issued concurrently with promotions.
**Why:** the pilot tester's reads repeatedly failed only on the search during a concurrent burst.

## Shared balances and cooldown (multi-instance production)
- Production is autoscale with several instances, so process-local caches and cooldowns did not stop repeat Square reads (Dec 1: later member reads 503'd from one instance's local cooldown while others kept calling). Balances and 429 cooldowns now live in Postgres and are shared by app and dashboard; program/history caches are still per instance.
- The account search already returns the balance; never add a follow-up account GET on read paths (it was the call that 429'd on Nov 28 and Dec 1).
- Invalidation is per account (plus program/restaurant scope), not the restaurant-wide cursor; otherwise every member's purchase refreshes every other member.
**Why:** user requirement for Kevin's in-store pilot: no refresh storms, confirmed balance first, stale shown honestly.
**How to apply:** new Square read paths must use the shared balance store and must not read optional data while the balance is stale.
