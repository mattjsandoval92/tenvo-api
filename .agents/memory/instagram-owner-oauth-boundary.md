---
name: Instagram owner OAuth boundary
description: Why tenant Instagram authorization uses the merchant app and dashboard origin rather than a workspace connector or separate API host.
---

Use owner-initiated authorization through Tappass's own Meta/Instagram app for each tenant, not a single workspace Instagram connection.

**Why:** This integration supplies each tenant's customer Home feed. A workspace connector authorizes one workspace account and does not establish the initiating tenant/owner boundary.

**How to apply:** Preserve independent tenant connections and basic profile/media-only scope; the user excluded messaging, comments, and publishing from this integration.

The OAuth callback must share the initiating dashboard's HTTPS origin, even though Tenvo also has a separate public API domain.

**Why:** Staff session cookies are host-only. Returning to the API host after starting on the dashboard host loses the session binding; accepting an unbound state would remove the ownership/CSRF protection.

**How to apply:** Verify the current published dashboard origin before defining production callbacks. In an embedded workspace preview, open the dashboard in a standalone tab and establish its staff session before initiating Meta authorization.

Treat the token exchange's Instagram app-scoped user ID and the Graph profile ID as different identities.

**Why:** Meta privacy requests identify the app-scoped user, not necessarily the Graph profile. Assuming equality can erase a different account or leave the requesting account's data behind.

**How to apply:** Preserve the verified mapping and server-owned provenance of imports, even after disconnects or account switches. Never infer deletion ownership from usernames or a bare `ig_` media prefix. Older privacy events and stale drafts must not erase newer consent or restore deleted imports.
