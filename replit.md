# Tenvo Multi-Tenant Operations

The Express API and staff dashboard for operating isolated membership programs across multiple tenant organizations.

This Repl owns the multi-tenant Tenvo API and staff dashboard only. Customer-facing membership apps, including Hammer Burger's member experience, live in separate Repls and must not be recreated as artifacts here.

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
- `ALLOW_DEV_ORIGINS` defaults to `false` and is `false` in production. Set it to `true` only temporarily if a local web preview must call the deployed API; native apps do not need it.
- Member SMS needs secrets `TENVO_TWILIO_API_KEY_SID`, `TENVO_TWILIO_API_KEY_SECRET`, `TENVO_TWILIO_ACCOUNT_SID` and `TENVO_TWILIO_VERIFY_SERVICE_SID`, plus `TWILIO_SMS_READY=true`. The account and Verify service identifiers are read from the environment, not the source. If either is missing, SMS sign-in reports as not configured and email sign-in keeps working.
- `RUN_SEED_ON_BOOT` defaults to `false`. It is temporarily `true` in production to insert missing baseline tenants, locations, and plans; remove it once tenants are created through the admin dashboard.
- Member email uses the Resend API. Required configuration: secret `RESEND_API_KEY` and env `MAIL_FROM`.
- `MAIL_FROM` is `noreply@tenvo.app`. The `tenvo.app` sending domain is verified in Resend.
- Apple Wallet cards (optional, off until all are set): `APPLE_PASS_TYPE_ID`, `APPLE_TEAM_ID`, secrets `APPLE_PASS_CERT_PEM`, `APPLE_PASS_KEY_PEM` (plus `APPLE_PASS_KEY_PASSPHRASE` if the key is encrypted) and `APPLE_WWDR_CERT_PEM` (Apple WWDR G4). PEMs may be pasted as-is or base64 encoded. `API_BASE_URL` must be https so devices can fetch updates.
- Google Wallet cards (optional, off until both are set): `GOOGLE_WALLET_ISSUER_ID` and secret `GOOGLE_WALLET_SERVICE_ACCOUNT_JSON` (the service account's JSON key, as-is or base64).
- Wallet cards need migration `lib/db/migrations/20261216_wallet_passes.sql`.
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

Tenvo provides tenant administration, staff and member authentication, membership plans, entitlements, passes, operational redemption, reporting, branding, and a provider-neutral POS boundary. Skytab/Shift4 remains authoritative for ordering, gift cards, and broad loyalty.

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
