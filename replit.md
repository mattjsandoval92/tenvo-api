# Multi-Tenant Membership API

An Express API foundation for serving isolated membership experiences to multiple tenant organizations.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (workflow port 8080)
- `pnpm --filter @workspace/api-server run build` — build the production API bundle
- `pnpm --filter @workspace/api-server run start` — start the built API on `0.0.0.0:$PORT`
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `lib/db/src/schema/membership.ts` — Drizzle/Postgres source of truth for tenants, locations, schedules, members, and staff users.
- `artifacts/api-server/src/shared/` — shared API-facing schema exports and request/config types.
- `artifacts/api-server/src/server/tenant-resolution.ts` — active-tenant resolution and rejection of ambiguous requests.
- `artifacts/api-server/src/server/storage.ts` — tenant-first storage functions with tenant predicates.
- `artifacts/api-server/src/server/pos/PosAdapter.ts` — POS integration seam and safe manual adapter.
- `artifacts/api-server/src/routes/tenant.ts` — unauthenticated public tenant configuration endpoint.
- `artifacts/api-server/src/seed.ts` — repeatable sample data for tenants `a` and `b`.

## Architecture decisions

- Public tenant configuration is explicitly selected by `/api/tenant/:slug`; it is not a default tenant fallback.
- Protected routes resolve tenants only from an authenticated principal, `X-Tenant-Id`, or `tenantId` query selection.
- The public config route has a separate slug-only resolver and does not share protected-route tenant selection.
- Storage functions accept `tenantId` first so tenant scope is required at every call site for member and location data.
- POS providers are capability-based; the manual adapter returns `{ supported: false }` instead of throwing when a capability is unavailable.
- Public config responses are cacheable for 30 seconds and use `config_version` as their ETag version.
- Publishing targets the existing API server as an Autoscale deployment; no frontend artifact is required for the API deployment.

## Product

The API currently provides the tenancy foundation for a future membership platform: tenant-specific branding and vocabulary, active locations with schedules, scoped member storage, and a provider-neutral POS boundary. It intentionally does not include product features or local authentication yet.

## User preferences

No additional preferences recorded.

## Gotchas

- A request must resolve to an active tenant; there is no first-active or default tenant fallback.
- Run `pnpm --filter @workspace/api-server run seed` after schema setup to load the two sample tenants.
- Production domains: API at `https://api.tenvo.app`, admin dashboard planned for `https://admin.tenvo.app`, and marketing site planned for `https://tenvo.app`.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
