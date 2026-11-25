---
name: Preview and publish schema boundary
description: Pinned synthetic preview preparation does not stage migrations for managed production.
---

Schema applied only to a pinned synthetic preview does not participate in the managed development-to-production publish diff. Before publishing a feature developed there, explicitly align the managed development schema with its checked-in migrations.

**Why:** A publish can compile successfully and report no schema diff while the new server crashes on missing tables: the preview has them, but managed development and production both lack them.

**How to apply:** Compare relation existence in managed development and read-only production. Apply narrowly scoped additive DDL to managed development only, without synthetic seeds or customer-data copies. Inspect the publish diff for removals or truncation before the user retries publishing. Never use the pinned preview preparation script against production or add startup/build-time production DDL.

**Resolved drift (2026-11-25):** development's staff-session primary key was renamed to match production (`staff_sessions_pkey`); connect-pg-simple names it `session_pkey` when it creates the table, so a fresh development database will reintroduce a RENAME in the Publish diff. Align development, not production.
