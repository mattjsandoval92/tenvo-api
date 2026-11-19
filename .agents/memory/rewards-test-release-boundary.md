---
name: Rewards test release boundary
description: Existing app listings and isolated sandbox testing must remain separate from public memberships and live sellers.
---

Rewards testing uses beta builds in the **existing iOS and Android app listings**,
not a separate app. Public membership builds must remain unchanged.

**Why:** The user explicitly specified this release approach.

**How to apply:** Keep rewards testing behind beta-only entry and server-authorized
device pairing. Do not introduce a separate app listing or modify the public
membership release to enable testing.

Testing belongs to an isolated synthetic Square sandbox workspace, never a live
seller or real members. Existing live Square credentials must not be repurposed.

**Why:** The user requires live seller connections and membership behavior to
remain unchanged while testing rewards.

**How to apply:** Use separately named private sandbox credentials and
sandbox-only provider hosts; do not activate live rewards or use live seller data
as fixtures.

Development and production may share one Square Sandbox merchant and loyalty
program even though each has separate application database rows. Provisioning
must search the reserved synthetic phone within the verified program, verify a
single matching account, and reuse it; create only when the search is complete
and returns no match. Keep creation idempotent so retries can recover safely.

**Why:** The production provision request passed Sandbox preflight but Square
rejected account creation with `BAD_REQUEST`; a read-only Sandbox search found
the reserved synthetic phone already mapped in that program.

**How to apply:** Treat the Sandbox account as shared provider state, not as a
per-deployment resource. Fail closed if the search is incomplete or ambiguous.

Six-digit pairing codes have low entropy and must use a server-keyed HMAC at
rest, preserving leading zeros in the canonical string. Continue verifying
unexpired legacy 24-character codes with their original hash format. Keep
device-token hashing and authorization separate and unchanged.

**Why:** Short codes are easy to enumerate from an unkeyed database hash, while
existing issued codes and installed device clients must remain compatible.

**How to apply:** Normalize only the new code's optional display space before
HMAC verification; never parse it as a number or reuse the pairing hash for
device access tokens.

The hosted Rewards test service has its own Square Sandbox access token,
separate from seller OAuth connection rows. The paired devices are Tenvo's
existing iOS and Android Rewards test clients using six-digit pairing codes,
not Square Terminal devices.

**Why:** The user confirmed the hosted dashboard has already completed synthetic
purchases and redemptions, and clarified what “paired devices” means.

**How to apply:** Determine Rewards test credential readiness from that service's
private configuration and synthetic workspace, not from `tenant_square_connections`.
Route its webhook refreshes through its own workspace and paired-device auth;
never deliver those events to real member channels or treat these devices as
Square Terminal hardware.

Square Sandbox token ownership can be checked read-only with
`POST https://connect.squareupsandbox.com/oauth2/token/status`; a verified call
returned `client_id` on 2026-11-19. Do not assume this is production-only or infer
the Rewards token's application from seller OAuth configuration.

**Why:** The dedicated Rewards token resolved to a different Sandbox application
than the configured Tenvo Loyalty seller OAuth app. Enabled subscriptions in one
app do not establish correct signature/subscription alignment for another.

**How to apply:** Inspect only allowlisted nonsecret identity fields from the
response, never log the token or full response, and verify the owning app's
subscription and private signature-key alignment before claiming real delivery.

Sandbox merchant changes must retire the old workspace, not rebind its identity
or copy its points/provider IDs. Keep the old credentials until all uncertain
operations can be reconciled; do not override uncertainty merely to unblock a
migration. Retain historical rows and require fresh pairing afterward.

**Why:** The user requires safe migration to Tenvo Loyalty's Default Test Account
while preserving historical evidence and all live seller state.

**How to apply:** Serialize retirement with provisioning/operations, use read-only
reconciliation, and reject stale generation-bound requests after replacement.
