---
name: Stripe malformed credential diagnostics
description: Distinguish a masked secret entry from a usable credential without exposing it.
---

A saved secret's existence does not establish that it contains the complete
credential. Masked placeholders can still match a test-key prefix.

**Why:** A masked value caused the Stripe SDK to report `StripeConnectionError`
with internal detail code `ERR_INVALID_CHAR`, misleadingly resembling a network
failure; Stripe's HTTP response rejected it as an invalid API key.

**How to apply:** Validate non-sensitive credential-format predicates before
network calls. Inspect only safe error classifications, never provider messages
that might echo the key. Request replacement through the secure Secrets form;
never attempt to reconstruct a key from its masked display.