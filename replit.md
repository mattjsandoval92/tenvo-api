# Multi-Tenant Membership API

An Express API foundation for serving isolated membership experiences to multiple tenant organizations.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (workflow port 8080)
- `pnpm --filter @workspace/api-server run build` — build the production API bundle
- `pnpm --filter @workspace/api-server run start` — start the built API on `0.0.0.0:$PORT`
- `pnpm --filter @workspace/api-server run test` — run the authentication isolation tests
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string
- Required env: `SESSION_SECRET` — signs staff cookie sessions
- `ALLOW_DEV_ORIGINS` defaults to `false`. It is temporarily `true` in production so Expo development clients can reach the deployed API; set it to `false` before real customers use the app.
- `RUN_SEED_ON_BOOT` defaults to `false`. It is temporarily `true` in production to insert missing baseline tenants, locations, and plans; remove it once tenants are created through the admin dashboard.
- Member email uses the Resend API. Required configuration: secret `RESEND_API_KEY` and env `MAIL_FROM`.
- `MAIL_FROM` is `noreply@tenvo.app`. The `tenvo.app` sending domain is verified in Resend.
- `DEV_ECHO_AUTH_CODE` defaults to `false`. When explicitly `true` outside production, member code requests return the plaintext code for development without SMTP. It must be `false` before any real customer uses the app and is always blocked in production.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: request schemas derived directly from Drizzle tables with `drizzle-zod`
- Build: esbuild (CJS bundle)

## Where things live

- `lib/db/src/schema/membership.ts` — Drizzle/Postgres source of truth plus derived request validation schemas.
- `artifacts/api-server/src/shared/` — local API response types and shared schema exports.
- `artifacts/api-server/src/server/tenant-resolution.ts` — active-tenant resolution and rejection of ambiguous requests.
- `artifacts/api-server/src/server/storage.ts` — tenant-first storage functions with tenant predicates.
- `artifacts/api-server/src/server/member-auth.ts` — one-time member codes, rate limits, and opaque bearer sessions.
- `artifacts/api-server/src/middlewares/auth.ts` — separate member bearer and staff cookie authorization.
- `artifacts/api-server/src/routes/auth.ts` — member and staff authentication endpoints.
- `artifacts/api-server/src/server/pos/PosAdapter.ts` — POS integration seam and safe manual adapter.
- `artifacts/api-server/src/routes/tenant.ts` — unauthenticated public tenant configuration endpoint.
- `artifacts/api-server/src/seed.ts` — repeatable sample data for tenants `a`, `b`, and `hammer-burger`.

## Architecture decisions

- Public tenant configuration is explicitly selected by `/api/tenant/:slug`; it is not a default tenant fallback.
- Protected routes resolve tenants only from an authenticated principal, `X-Tenant-Id`, or `tenantId` query selection.
- The public config route has a separate slug-only resolver and does not share protected-route tenant selection.
- Storage functions accept `tenantId` first so tenant scope is required at every call site for member and location data.
- POS providers are capability-based; the manual adapter returns `{ supported: false }` instead of throwing when a capability is unavailable.
- Public config responses are cacheable for 30 seconds and use `config_version` as their ETag version.
- Publishing targets the existing API server as an Autoscale deployment; no frontend artifact is required for the API deployment.
- Member authentication uses emailed one-time codes and opaque bearer sessions; the session row is the sole tenant authority on authenticated member routes.
- Staff authentication uses independent Postgres-backed cookie sessions, current database roles, and an explicit platform-admin tenant switch.

## Product

The API currently provides the tenancy foundation for a future membership platform: tenant-specific branding and vocabulary, active locations with schedules, scoped member storage, and a provider-neutral POS boundary. It intentionally does not include product features or local authentication yet.

## User preferences

No additional preferences recorded.

## Gotchas

- A request must resolve to an active tenant; there is no first-active or default tenant fallback.
- Run `pnpm --filter @workspace/api-server run seed` after schema setup to load the two sample tenants.
- Production domains: API at `https://api.tenvo.app`, admin dashboard planned for `https://admin.tenvo.app`, and marketing site planned for `https://tenvo.app`.
- Known admin routing gap: the admin app has no client-side router, so a deep link such as `/admin/members` loads the SPA but opens the default overview view.
- Known admin session gap: `/api/admin/session` does not exist and is not used; the admin app checks the current staff session through `/api/staff/me`.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
