---
name: Destructive integration-test isolation
description: Safety rule for database-backed auth and membership integration suites.
---

Run opt-in database integration suites in a separately created temporary PostgreSQL database, push the current schema there, and force-drop it afterward.

**Why:** These suites create and delete tenants, members, memberships, entitlements, ledgers, and authentication records. Cleanup bugs must not put development or customer-like data at risk.

**How to apply:** Point `DATABASE_URL` at the temporary database before importing the app or running tests, enable only the required opt-in flags, and keep an outer drop-on-exit cleanup even when the test process fails.

Force-stopping a background process through workspace tooling may bypass its
signal handlers and `finally` cleanup. Record each disposable database's name
when creating it, and confirm deletion after forced termination. If needed,
explicitly drop only that known database, not every database with a shared test
prefix (another agent may own a concurrent sandbox).

**Why:** A background sandbox was terminated without its normal cleanup output;
the recorded temporary database names were needed to safely remove leftovers.