---
name: Square omits empty arrays
description: Square returns `{}` (no array key) for zero search results; test mocks must reproduce that shape.
---
Square list/search endpoints omit empty arrays entirely, e.g. a loyalty account search with no matches returns `{}`, not `{"loyalty_accounts":[]}`.

**Why:** Sandbox provisioning against a fresh merchant failed with "could not verify the reserved synthetic loyalty account" because the code required an array, while mocks always returned `[]` so tests passed. It only worked before because the old merchant already had the account.

**How to apply:** Treat a missing array as empty (still honour `cursor` as incomplete), but treat an unreadable 2xx body as uncertain, never as empty. Make provider mocks omit empty arrays like Square does.
