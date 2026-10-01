---
name: Stripe test-clock verification
description: Avoid mistaking simulated renewal finalization delays for failed webhook delivery.
---

A ready Stripe test clock does not establish that renewal collection or
webhook delivery has completed. Check the invoice's state separately before
diagnosing an application renewal failure.

**Why:** Initial automatic paid activation worked, but advancing only just past
the renewal boundary left the new recurring invoice in draft. The apparent
renewal failure disappeared after advancing through Stripe's simulated
automatic-finalization delay.

**How to apply:** Advance to the billing boundary, inspect the renewal invoice,
then advance through any required simulated finalization/collection delay and
wait separately for the application's paid/failure event effect. Do not
manually pay an invoice and report that as automatic renewal.