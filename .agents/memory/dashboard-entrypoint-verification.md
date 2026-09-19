---
name: Dashboard entrypoint verification
description: How to avoid implementing dashboard UI in a source tree the registered artifact does not actually render.
---

Before changing a dashboard, verify the source module loaded by the registered artifact rather than assuming the artifact directory owns its rendered application.

**Why:** A dashboard artifact can be a thin Vite wrapper around a different source tree. Builds can pass while edits to a parallel, unused application never appear in the browser.

**How to apply:** Inspect the artifact entry module and, for significant UI work, confirm the browser’s loaded module URL or served module graph before considering the integration complete.