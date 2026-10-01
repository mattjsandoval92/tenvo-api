---
name: Hosted preview cookie rewriting
description: Diagnose SameSite attributes using direct and proxied responses without weakening CSRF protections.
---

The hosted development preview proxy can rewrite a server's `SameSite=Lax`
cookie to `SameSite=None`, retaining Secure and HttpOnly on HTTPS.

**Why:** On 2026-10-01, the same synthetic member sign-in returned Lax directly
from the local server and None through the hosted HTTPS preview. Browser
verification initially mistook this for an application policy bug.

**How to apply:** Compare direct-server and hosted response attributes when
diagnosing cookie issues. Do not claim the browser received Lax merely because
the application configured it. Preserve server-side same-origin mutation
checks; preview-proxy rewriting is not a reason to weaken CSRF protections.