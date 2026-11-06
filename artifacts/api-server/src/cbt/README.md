# Cold Beer Tracker isolated backend

## Safety boundary

This module is intentionally non-production. Every request checks:

1. `NODE_ENV` is not production.
2. `CBT_ISOLATED_DATABASE` names a newly created `tenvo_cbt_test_<UUID>` database.
3. The connected database identity matches that name.
4. The authenticated tenant is the active `cold-beer-tracker` business enrolled in `cbt_businesses`.

Member tenant identity comes from the member session, never a header. Staff use the current staff tenant and database role. Owner mutation endpoints additionally require the configured dashboard Origin. Location staff must have an explicit assignment for a redemption.

`schema.sql` is NOT a managed-development migration and is NOT run on application startup, build, production or the shared preview database. Do not push this schema to those databases. The disposable runner applies it explicitly to its newly created empty database. Existing application schemas/migrations are applied there to run synthetic regressions, without copying customer records.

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

## Still pending

The real curated directory (139 rows, 136 distinct readings, 135 mapped) has not been imported. Partner commercial/reset/settlement decisions are not finalized. Shopify permanent myshopify domain and supported per-business authorization are pending. The existing mobile design is untouched and is not connected to these APIs.
