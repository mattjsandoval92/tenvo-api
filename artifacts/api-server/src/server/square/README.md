# Square seller connections — review/setup

This integration is owner-dashboard seller authorization only. It does not activate
member rewards, change tenant mode or Stripe memberships, enroll a seller in paid
Square Loyalty, create payments, or change Square program settings.

## Setup (not performed by this change)

Configure a Square Developer application for each environment. Use application OAuth
credentials, not a restaurant-wide personal access token. Each seller signs in through
Square and authorizes its own account. No Replit workspace Square connection is required.

Nonsecret configuration:

- `TENVO_SQUARE_DASHBOARD_URL`
- `TENVO_SQUARE_SANDBOX_APPLICATION_ID`
- `TENVO_SQUARE_SANDBOX_REDIRECT_URI`
- `TENVO_SQUARE_SANDBOX_WEBHOOK_NOTIFICATION_URL`
- `TENVO_SQUARE_PRODUCTION_APPLICATION_ID`
- `TENVO_SQUARE_PRODUCTION_REDIRECT_URI`
- `TENVO_SQUARE_PRODUCTION_WEBHOOK_NOTIFICATION_URL`

Secrets (independent per environment):

- `TENVO_SQUARE_SANDBOX_APPLICATION_SECRET`
- `TENVO_SQUARE_SANDBOX_TOKEN_ENCRYPTION_KEY`
- `TENVO_SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY`
- `TENVO_SQUARE_PRODUCTION_APPLICATION_SECRET`
- `TENVO_SQUARE_PRODUCTION_TOKEN_ENCRYPTION_KEY`
- `TENVO_SQUARE_PRODUCTION_WEBHOOK_SIGNATURE_KEY`

Encryption keys are 32 cryptographically random bytes, encoded as 64 hex characters.
Do not reuse Instagram keys, seller personal tokens or Stripe secrets. Do not rotate
a key without a credential migration or a planned reconnect.

Published dashboard origin verified through deployment metadata: `https://tenvo.app`.
After review and a separately approved publish, use:

- Dashboard configuration: `https://tenvo.app/admin/`
- Shareable owner link: `https://tenvo.app/admin/?panel=square`
- Sandbox callback: `https://tenvo.app/api/admin/integrations/square/sandbox/callback`
- Production callback: `https://tenvo.app/api/admin/integrations/square/production/callback`
- Sandbox notification URL: `https://tenvo.app/api/webhooks/square/sandbox`
- Production notification URL: `https://tenvo.app/api/webhooks/square/production`

The callback and dashboard MUST have the same HTTPS origin because staff cookies are
host-only. Do not substitute the separate API domain for either callback. For isolated
preview testing configure both URLs with the same preview origin; never repoint the
production application to a workspace URL.

Requested permissions are fixed server-side:
`CUSTOMERS_READ CUSTOMERS_WRITE LOYALTY_READ LOYALTY_WRITE MERCHANT_PROFILE_READ ORDERS_READ ITEMS_READ`.
No payment, subscription, order-write, catalog-write or merchant-profile-write scope
is requested. The owner panel exposes read-only customer, loyalty, catalog and linked
order views; it does not write customers, points, rewards, orders or program settings.

## Storage and release safety

Only two new tables and their indexes/checks are added, represented in both the
Drizzle schema and the additive SQL migration. Existing rows/tables are not rewritten.
No startup DDL is added. Before publishing, separately review/stage these additive
schema changes through the normal managed-database process. An unmigrated database
returns a truthful storage/setup-needed state rather than breaking the dashboard.
No shared preview or production schema was modified during development.

One connection per tenant AND environment; an active seller/environment cannot be
shared across tenants. Access and refresh tokens are encrypted separately, with AAD
binding provider, environment, application, tenant, merchant and credential kind.
The public status DTO uses an explicit allowlist and never returns ciphertext or tokens.

OAuth state has a 10-minute TTL, is hashed and bound to the tenant, owner, staff-session
hash, environment and generation. Consumption is one-use. Connect/reconnect increments
the generation and replaces pending states. Disconnect clears pending states and
increments the generation. Credential writes and refresh/disconnect are serialized by
a per-connection row lock; an old consumed callback cannot restore replaced access.

Automatic checks run every 15 minutes, inspect connections last checked over an hour
ago and renew credentials at least every seven days / within seven days of expiry.
Explicit Refresh status runs the same provider checks and renews if due. Refresh-token
rotation is saved even if a subsequent metadata request fails. Authorization failures
erase local credentials and require reconnect; provider outages remain retryable and
are not advertised as connected. No raw provider errors, query codes or tokens are logged.

Disconnect requires explicit confirmation AND the current generation. It revokes the
application's authorization for the seller, then clears local credentials and choices.
Square revocation can affect this application's other tokens for that merchant; the
confirmation explains that impact. A failed revocation is not reported as success.
Program configuration remains in Square. Loyalty availability is read-only readiness,
not an assertion that Tenvo member rewards are activated.

## API contract

Prefix: `/api/admin/integrations/square/{sandbox|production}`.
All endpoints require `requireStaff("owner")`: active owners or selected-tenant platform
administrators. Managers/staff/members cannot authorize. Tenant IDs are session-owned.
Mutations require the exact configured dashboard Origin. Responses are no-store.

- `GET /`: safe connection status / configuration names and storage readiness.
- `POST /connect` `{}`: `{authorizationUrl}` for a same-tab Square redirect.
- `GET /callback?state=...&code=...` or Square denial: validate/consume state, exchange
  server-side, verify merchant/application/scopes, redirect 303 to the configured
  dashboard with `panel=square&square=connected|denied|failed&square_env=...`.
  Invalid/replayed/wrong-session state returns 400 without redirecting; missing staff
  authentication returns 401/403 without exchanging a code.
- `POST /refresh` `{}`: recheck identity, permissions, locations and Loyalty; renew if due.
- `POST /loyalty/lookup` `{memberId}`: resolve the selected member inside the current
  tenant and require their verified North American phone, then search the connected
  seller's Square Loyalty program and verify the exact Square phone mapping,
   then return the current account balance, Square program earning rules and reward tiers,
  active/scheduled promotions, issued rewards, recent selected-location events and linked
  orders when `ORDERS_READ` permits. Multiple matches are rejected rather than guessed.
   This endpoint performs live reads on every lookup; it does not create a local points
   ledger. The response also contains an opaque, subject-bound live-update channel token
   and a durable event cursor; the Square Loyalty account ID is not returned.
- `PUT /selection` `{merchantId,locationIds,generation}`: save active authorized locations.
  Only the verified seller can be chosen. Reconnect is required to switch seller.
- `POST /disconnect` `{confirmed:true,generation}`: revoke and clear this connection.

Status fields: `environment,configured,setupNeeded,storageReady,status,merchant,locations,
selectedLocationIds,permissions,missingPermissions,expiresAt,lastCheckedAt,error,loyalty,
webhook,rewardsActive:false,generation`. Webhook status includes configuration names,
notification URL, last verified delivery time and event type. No credential fields.
`setupNeeded` contains variable names only; provider errors are reduced to safe reason codes.

Validation: 400 invalid input/state/selection; 401 unauthenticated; 403 insufficient
role/origin/context; 404 no matching Loyalty account; 409 stale generation, ambiguous
phone mapping, unavailable program or invalid location selection; 502 provider failure;
503 incomplete application configuration or storage unavailable. Provider details,
tokens and searched phone numbers are not written to application logs.

## Square webhook subscription and delivery

Create a separate webhook subscription in the Square Developer Console for each Square
application/environment. The API version is pinned to `2026-09-16`. Subscribe to:

- `loyalty.event.created` — includes Square-recorded points earned, redemptions,
  adjustments and any loyalty events Square records after a refund.
- `loyalty.account.created`, `loyalty.account.updated`, `loyalty.account.deleted`.
- `loyalty.program.created`, `loyalty.program.updated`.
- `loyalty.promotion.created`, `loyalty.promotion.updated`.

Use the exact environment-specific notification URL above in Square and set the matching
`TENVO_SQUARE_{SANDBOX|PRODUCTION}_WEBHOOK_NOTIFICATION_URL` to that same full URL.
Square's subscription signature key is private: save it only as the matching
`TENVO_SQUARE_{SANDBOX|PRODUCTION}_WEBHOOK_SIGNATURE_KEY` secret. Do not paste it into
chat, source control, logs, screenshots or native apps. Sandbox and production use
different URLs and keys. The runtime rejects a URL with a different origin/path, a
missing/mismatched Square environment header, or an invalid HMAC. Square's signature is
verified against the exact notification URL concatenated with the original raw request
body before JSON parsing.

Public receiver: `POST /api/webhooks/square/{sandbox|production}`. It accepts only the
allowlisted Loyalty event types and a connected seller mapped to that environment.
Square retries on transient database failure (503); valid unmatched seller events and
duplicate notifications receive 2xx to stop retries. Event IDs are unique within an
environment. Stored data is limited to tenant/environment/merchant, event ID/type/time,
scope and (when present) Square Loyalty account ID. Raw webhook payloads, phone numbers,
balances and point deltas are not stored. A successful delivery is a cache invalidation
only: the next owner or member read after it confirms the balance with Square again
(shared balance store, `square_loyalty_snapshots`; see `balance-store.ts`).
Delayed or duplicated webhooks cannot add/subtract points or overwrite a balance.

`webhook.status=receiving` means a signed event from a connected seller was durably saved;
it does not prove Square's subscription is currently enabled or that each event type is
selected. `awaiting_first_delivery` means the configured endpoint has not yet received a
matching signed event. The owner dashboard shows the last verified receipt and uses a
foreground refresh fallback until a recent delivery and live stream are both available.

## Native member-app contract (iOS and Android)

The native apps are separate projects and were not changed here. In an authenticated
member session, the app can:

- `GET /api/me/square-loyalty` with the existing member bearer token. The server derives
  tenant/member from that session, requires an active member and verified phone, and
  returns the member's production Square snapshot, `eventCursor` and opaque `channelToken`.
  It does not accept a tenant ID, member ID, phone number or Square account ID from the app.
- Open `GET /api/me/square-loyalty/events?after={eventCursor}&channel={channelToken}` as
  an authenticated `text/event-stream` request. Include the same member bearer token in
  the `Authorization` header. On `square.loyalty.changed`, discard any local balance
  assumption and call the snapshot endpoint again. Keep the SSE `Last-Event-ID` when
  reconnecting; events missed while the app is suspended are replayed from the cursor.

The channel token is encrypted, expires after one hour and is bound to environment,
tenant and member. Never log it or put the member session token in a URL. The stream can
close after about 55 seconds; clients should reconnect with the latest event ID. On app
foreground/open, fetch the snapshot even if an earlier stream looked connected; while
the stream is unavailable, retain a manual/foreground refresh fallback. Background push
delivery is not provided by this API.

## Hammer Burger pilot notes

The dashboard reads Square's program and current account data; Square remains authoritative
for earning, balance changes and register redemption. A balance is program-wide, while
the displayed activity and linked orders are limited to the saved Tenvo location selection.
The dashboard reads the searched account from Square on lookup, after each verified
webhook invalidation and on manual/foreground fallback refresh. Search results are not
persisted by Tenvo. The owner checklist in the panel covers POS earn verification,
register redemption, balance comparison and refund follow-up.

Linked orders do not include payment/refund status because this seller connection does not
request `PAYMENTS_READ`. Square Loyalty adjustments are displayed only after Square records
them; Tenvo does not infer a refund adjustment or change points. If Square does not return a
linked order, loyalty balance/history remain visible and the purchase section explains the
permission or availability limit.

## Verification

`node scripts/src/cbt-sandbox.mjs --square-only` creates and drops a fresh local
synthetic database, applies the additive migration and runs Square integration/provider,
rendered dashboard, and existing Instagram provider tests. The Square integration tests cover
owner/tenant access, phone normalization and ambiguity, selected-location filtering,
webhook signatures, environment separation, deduplication, out-of-order delivery, durable
cursor replay, seller/member isolation, read-through balance refresh, program/reward reads,
safe errors and the absence of Square write calls. Synthetic webhook signatures are
generated with the test key and Square HTTP responses are mocked. The rendered UI test
uses a synthetic event stream and fake Square balances; neither is a real Square delivery.
There is no seller authorization, live API call, paid subscription or points transaction.
Existing membership/Stripe regression suites use the same runner without the flag.
The runner strips all external credentials from child processes.

Square documentation consulted: OAuth permissions, token management, webhooks signature
verification and Loyalty webhook event references on developer.squareup.com. Actual
Square delivery remains a separate acceptance step after both subscriptions and secrets
are configured; synthetic tests do not prove Square Developer Console setup or seller
program enrollment.
