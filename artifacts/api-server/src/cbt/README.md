# Cold Beer Tracker backend

## Availability

Cold Beer Tracker is switched on per business, not per environment and not by a reserved slug.

A business can use it when all of these hold:

1. Its tenant is active.
2. It has a row in `cbt_businesses` (created by enrolment).
3. Its tenant has `features.coldBeer.<capability> = true`.

Capabilities: `directory` (bars, readings, import), `community`, `offers` (partners, locations, staff assignments, offers, redemptions) and `store`. Only `directory` and `community` can be switched on for a real business. `offers` and `store` still run on synthetic/mock rules and stay sandbox-only until their commercial and authorization decisions are made.

A platform administrator enrols a business from Client workspaces in the dashboard, or with `PUT /api/platform/tenants/:id/cold-beer` `{enabled, capabilities?: {directory, community}, website?, adminSections?}`. Enrolment marks the business `synthetic = false`. Switching off closes access and keeps the records.

The disposable sandbox is unchanged: a synthetic business (`synthetic = true`) inside a `tenvo_cbt_test_<UUID>` database gets every capability so the full suites can run. A non-synthetic business follows its own settings even there.

Member tenant identity comes from the member session, never a header. Staff use the current staff tenant and database role; a platform administrator working inside a selected business acts as its owner. Owner mutation endpoints additionally require the configured dashboard Origin. Location staff must have an explicit assignment for a redemption.

## Schema

Tables are declared in `lib/db/src/schema/cold-beer.ts` and mirrored by the re-runnable `lib/db/migrations/20261203_cold_beer_tracker.sql`. They reach managed development through the normal schema push and production through the publish diff. Nothing here runs as startup or build-time DDL. Before publishing, confirm the `cbt_*` tables exist in managed development and that the publish diff only adds them.

## Run

- `node scripts/src/cbt-sandbox.mjs` — creates a fresh database, applies schemas, runs the enumerated CBT and existing membership/Hammer suites, then drops only that database even on test failure.
- Build the API first, then `node scripts/src/cbt-sandbox.mjs --serve` — fresh synthetic preview. Stopping the runner drops its database. No real delivery, billing, Instagram or connector credentials are inherited by the API child. Existing shared preview records are not copied or changed.

The runner refuses production and non-local PostgreSQL hosts before any database writes. The database name is printed for cleanup verification; credentials are not printed.

## API surface

All paths below begin `/api/cbt`. Auth uses existing Tenvo staff/member sessions.

Owner:
- `GET /admin/state`, `/admin/directory`, `/admin/audit`
- `POST /admin/bars` (upsert sourceKey), `/admin/readings` (immutable sourceKey import), `/admin/import` (restartable rows with bar and optional reading)
- `PUT /admin/partners/:barId` `{enrolled}`
- `POST /admin/locations` `{barId,name}`
- `PUT /admin/assignments` `{staffId,locationId,assigned}`
- `POST /admin/offers` `{id?,name,status,config}`; status only `draft` or `test`.
- `GET /admin/moderation`, `POST /admin/moderation/:id` `{action,reason}`
- `PUT /admin/member-controls/:id` `{moderator?,suspendedUntil?,reason}`
- `GET /admin/store`, `/admin/store/catalog`; `POST /admin/store/authorize` (honest pending 409), `/admin/store/disconnect`; `PUT /admin/store/products` `{productIds}`

Staff:
- `GET /staff/state` — assigned locations and synthetic test offers
- `POST /staff/redemptions` `{offerId,memberId,locationId,requestKey,confirmed:true}`

Members:
- `GET /member/directory`, `/member/offers`, `/member/posts`, `/member/posts/:id`
- `POST /member/posts` `{body,topic?,parentId?}`, `PATCH /member/posts/:id` `{body}`, `DELETE /member/posts/:id`
- `PUT /member/posts/:id/reaction` `{reaction:"like"|"cheers"|"helpful"|null}`
- `POST /member/posts/:id/report` `{reason}`, `PUT /member/blocks/:authorId` `{blocked}`
- Member moderators: `/member/moderation`, `/member/moderation/:id`, `/member/member-controls/:id` (suspensions only; owner assigns moderators)
- `GET /member/store/catalog`, `POST /member/store/carts` `{lines:[{variantId,quantity}]}`
- `GET /member/store/carts/:id/checkout`

Mock-only raw signed webhook: `POST /api/cbt/shopify-webhooks/:tenantId` with exact store domain, topic and HMAC headers. No live Shopify OAuth, tokens or webhook registrations are created. A future supported tenant-specific authorization adapter is still required; no global store credential is used.

## Behavioral details

- Directory name/city/temperature and distance filters are paginated. Temperature min/max values are Celsius after converting readings whose unit is known. Unknown-unit readings are not assigned a unit or compared numerically against Celsius filters. Distance radius excludes unmapped records; ordinary searches retain them. Search coordinates are SQL parameters only and are neither stored nor included in request logs.
- Repeat imports require stable tenant-scoped source keys. An existing reading with a conflicting payload returns 409, rather than silently becoming another measurement. Batch imports stop at an invalid row and report explicit partial progress; retrying the same keys does not duplicate measurements.
- Directory inclusion never grants partner status. Partners and locations are explicitly enrolled in the CBT network, not independent Tenvo tenants.
- Offer validity is start-inclusive/end-exclusive, using server time. Resets use the configured IANA timezone and local hour. Weeks start Monday, months on the first. Offer-row locks serialize network/local caps; retry-key locks and unique receipts protect concurrent/repeated confirmations. Redeemed test configurations are immutable. A retry returns its original receipt/balance snapshot.
- Only synthetic draft/test offers are supported. Commercial allowances, settlement rules and payouts remain undecided and are not activated.
- Community is text-only. Treat bodies as text; never inject them as HTML. Replies inherit topic; depth is capped at eight nodes. All member reads check every ancestor and both block directions. Removed/deleted ancestors cannot be reactivated. Removal wipes body text. Posting/reaction, report, block and deletion rate limits apply; suspension does not prevent deleting one's own content.
- Shopify status starts disconnected. Tests use a process-local per-tenant mock adapter, explicit product selection, variant availability and tenant/member/generation-scoped carts. Mock checkout URLs are synthetic and not payable. Disconnection/revocation clears selections and carts and invalidates generation. No live checkout has been tested.

## Public feed

`GET /api/public/:slug/bars` lists an enrolled business's bars with each bar's latest reading. It needs no session, is readable from any origin, is cached for 60 seconds and answers `If-None-Match` with 304. It returns 404 when the business has no directory. `/api/public/:slug/events` (published events) and `/api/public/:slug/posts` (published owner updates) work the same way for every business. See `src/routes/public-feeds.ts`.

## Loading the real directory

`node scripts/src/cbt-build-import.mjs <reference.json> [--unit F|C|unknown] > import.json` converts the curated public list into import rows. The owner pastes that file into Directory → Run import. Bars are keyed by name and city and readings by their source id, so the import is safe to repeat.

## Still pending

The curated directory has not been imported into a live business. Partner commercial/reset/settlement decisions are not finalized. Shopify permanent myshopify domain and supported per-business authorization are pending.
