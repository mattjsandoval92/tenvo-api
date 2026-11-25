---
name: Preview and publish schema boundary
description: Pinned synthetic preview preparation does not stage migrations for managed production.
---

Schema applied only to a pinned synthetic preview does not participate in the managed development-to-production publish diff. Before publishing a feature developed there, explicitly align the managed development schema with its checked-in migrations.

**Why:** A publish can compile successfully and report no schema diff while the new server crashes on missing tables: the preview has them, but managed development and production both lack them.

**How to apply:** Compare relation existence in managed development and read-only production. Apply narrowly scoped additive DDL to managed development only, without synthetic seeds or customer-data copies. Inspect the publish diff for removals or truncation before the user retries publishing. Never use the pinned preview preparation script against production or add startup/build-time production DDL.

**Known drift (seen 2026-11-25):** the staff-session primary key is named `session_pkey` in development but `staff_sessions_pkey` in production, so the Publish diff includes a constraint RENAME on the live sessions table. Metadata-only, but it is not part of feature work; call it out at publish review rather than assuming the diff is purely additive.
