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

When a preview workflow switches databases, inspect both the running API's
database and the prior disposable database before concluding that state was
erased or replaying a payment event. A previous database can remain accessible
while the restarted server uses a newly generated one.

**Why:** A connected-account invoice had already created an active membership
and webhook receipt in the prior database; the current API was reading from a
newer database with different tenant and member IDs.

**How to apply:** Compare tenant, member, plan, subscription, invoice, and
webhook receipt IDs read-only across the known test databases. Do not drop,
repoint, merge, or replay until the original identity and active runtime
database are reconciled.

For a Tenvo preview cutover, an exact-PID SIGKILL of the old runner prevented
its destructive `finally` block; the workflow supervisor then terminated the
API child and marked the service failed. The recorded databases remained
accessible.

**Why:** The preview runner's normal shutdown force-drops its disposable
database, so a routine workflow restart is unsafe until the runner cannot run
that cleanup.

**How to apply:** Record database identities and counts, create restricted
backups, SIGKILL only the verified old runner PID, then confirm the runner is
gone and each database still matches its inventory before restarting the
workflow.