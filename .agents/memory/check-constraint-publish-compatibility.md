---
name: Check-constraint publish compatibility
description: How to handle stricter checks when production still contains legacy values.
---

When a new check constraint conflicts with known legacy production rows, use a narrow staged constraint that admits only those confirmed legacy row/value pairs while rejecting all other invalid values. Normalize legacy values at the API boundary until an approved production data correction is complete, then restore the strict constraint.

**Why:** Publish validates schema changes against a disposable production fork before applying them. A strict constraint fails validation when legacy production data violates it, and agents must not mutate production or add deployment-time migrations. Drizzle Kit may also report “No changes detected” when only an existing CHECK expression changes.

**How to apply:** Confirm production values through read-only queries. Keep the schema source authoritative, explicitly align the development constraint when Drizzle misses the expression change, recompute the publish diff, and verify it is non-destructive before retrying Publish.