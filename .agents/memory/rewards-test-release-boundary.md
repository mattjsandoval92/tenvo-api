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
