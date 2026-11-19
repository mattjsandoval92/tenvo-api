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
- `TENVO_SQUARE_PRODUCTION_APPLICATION_ID`
- `TENVO_SQUARE_PRODUCTION_REDIRECT_URI`

Secrets (independent per environment):

- `TENVO_SQUARE_SANDBOX_APPLICATION_SECRET`
- `TENVO_SQUARE_SANDBOX_TOKEN_ENCRYPTION_KEY`
- `TENVO_SQUARE_PRODUCTION_APPLICATION_SECRET`
- `TENVO_SQUARE_PRODUCTION_TOKEN_ENCRYPTION_KEY`

Encryption keys are 32 cryptographically random bytes, encoded as 64 hex characters.
Do not reuse Instagram keys, seller personal tokens or Stripe secrets. Do not rotate
a key without a credential migration or a planned reconnect.

Published dashboard origin verified through deployment metadata: `https://tenvo.app`.
After review and a separately approved publish, use:

- Dashboard configuration: `https://tenvo.app/admin/`
- Shareable owner link: `https://tenvo.app/admin/?panel=square`
- Sandbox callback: `https://tenvo.app/api/admin/integrations/square/sandbox/callback`
- Production callback: `https://tenvo.app/api/admin/integrations/square/production/callback`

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
- `POST /loyalty/lookup` `{phone}`: normalize the app's North American phone format,
  search the connected seller's Square Loyalty program, verify the exact phone mapping,
  then return the current account balance, Square program earning rules and reward tiers,
  active/scheduled promotions, issued rewards, recent selected-location events and linked
  orders when `ORDERS_READ` permits. Multiple matches are rejected rather than guessed.
  This endpoint performs live reads on every lookup; it does not create a local points
  ledger or rely on a webhook subscription. Repeated events are deduplicated by Square
  event ID, and orders must match the selected location and, when supplied, customer ID.
- `PUT /selection` `{merchantId,locationIds,generation}`: save active authorized locations.
  Only the verified seller can be chosen. Reconnect is required to switch seller.
- `POST /disconnect` `{confirmed:true,generation}`: revoke and clear this connection.

Status fields: `environment,configured,setupNeeded,storageReady,status,merchant,locations,
selectedLocationIds,permissions,missingPermissions,expiresAt,lastCheckedAt,error,loyalty,
rewardsActive:false,generation`. No credential fields. `setupNeeded` contains variable
names only; provider errors are reduced to safe reason codes.

Validation: 400 invalid input/state/selection; 401 unauthenticated; 403 insufficient
role/origin/context; 404 no matching Loyalty account; 409 stale generation, ambiguous
phone mapping, unavailable program or invalid location selection; 502 provider failure;
503 incomplete application configuration or storage unavailable. Provider details,
tokens and searched phone numbers are not written to application logs.

## Hammer Burger pilot notes

The dashboard reads Square's program and current account data; Square remains authoritative
for earning, balance changes and register redemption. A balance is program-wide, while
the displayed activity and linked orders are limited to the saved Tenvo location selection.
The dashboard refreshes the searched account live when looked up, on manual refresh, and
periodically while that customer view remains open. Search results are not persisted by
Tenvo. The owner checklist in the panel covers POS earn verification, register redemption,
balance comparison and refund follow-up.

Linked orders do not include payment/refund status because this seller connection does not
request `PAYMENTS_READ`. Square Loyalty adjustments are displayed only after Square records
them; Tenvo does not infer a refund adjustment or change points. If Square does not return a
linked order, loyalty balance/history remain visible and the purchase section explains the
permission or availability limit.

## Verification

`node scripts/src/cbt-sandbox.mjs --square-only` creates and drops a fresh local
synthetic database, applies the additive migration and runs Square integration/provider
tests plus the existing Instagram provider tests. The Square integration tests cover
owner/tenant access, phone normalization and ambiguity, selected-location filtering,
event deduplication, reward/program reads, linked orders, safe provider errors and the
absence of Square write calls. Square HTTP responses are mocked;
there is no seller authorization, live API call, paid subscription or points transaction.
Existing membership/Stripe regression suites use the same runner without the flag.
The runner strips all external credentials from child processes.

Square documentation consulted: OAuth permissions, obtain/revoke token, token
introspection and Retrieve Loyalty Program on developer.squareup.com. The API version
is pinned to `2026-09-16`. Actual sandbox end-to-end Square approval remains a separate
authorized acceptance step after application configuration; mocked tests do not prove
seller approval or current seller program enrollment.
