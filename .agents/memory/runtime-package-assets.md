---
name: Runtime package assets
description: Preserve runtime-resolved package files when bundling the API.
---

Keep packages that resolve companion files from their installation directory
external to the API bundle.

**Why:** Testing with a fresh disposable database exposed a session-store
bootstrap failure hidden by pre-existing tables: bundling relocated the
package's runtime directory, so its companion SQL file could not be found.

**How to apply:** When adding a backend dependency with runtime file reads,
check its asset-resolution behavior before bundling it. Include a clean
database startup/sign-in check; tests importing source directly do not exercise
the production bundle's asset paths.