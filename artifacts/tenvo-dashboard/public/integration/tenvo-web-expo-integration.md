# Tenvo Web and Expo member integration

This guide describes the member-facing API that exists in this repository today.
It covers the current browser-cookie flow and the supported native bearer-token
flow. It does not describe a hypothetical native checkout deep link or payment
webhook implementation in a client.

All request/response values below are synthetic examples. `demo-club`,
`example.test`, example UUIDs, tokens, and URLs are not credentials or real
member records. Use an active tenant slug and real identifiers returned by the
API in an integrating client.

## API base URL and tenant selection

The API routes below are relative to the API origin and all begin with `/api`.
The current workspace development preview origin, read from the non-secret
`REPLIT_DEV_DOMAIN` value, is:

```text
https://4e93a57d-ab60-4e32-92c8-620eecb87383-00-17qkhh3l7qwzu.janeway.replit.dev
```

Preview downloads:

* [HTML guide](https://4e93a57d-ab60-4e32-92c8-620eecb87383-00-17qkhh3l7qwzu.janeway.replit.dev/tenvo-dashboard/integration/tenvo-web-expo-integration.html)
* [Markdown guide](https://4e93a57d-ab60-4e32-92c8-620eecb87383-00-17qkhh3l7qwzu.janeway.replit.dev/tenvo-dashboard/integration/tenvo-web-expo-integration.md)

For this preview, use that origin as the API base, then append `/api` and the
route (for example, `https://<preview-origin>/api/tenant/<slug>`). This is a
temporary development preview, not a production URL or a promise that another
deployment will use the same hostname. Deployment URL configuration can
separately set `API_BASE_URL` and `ADMIN_BASE_URL`; confirm those with the
deployment owner before shipping a client.

Before authentication, select an active tenant explicitly:

```http
GET /api/tenant/demo-club
```

This public route selects the tenant by slug. Its response includes
`operating_mode`, `config_version`, active mode-matching `plans`, feature flags,
branding, and location information. For example, these fields appear in a
representative response (other returned keys omitted):

```json
{
  "name": "Example Club",
  "operating_mode": "club",
  "config_version": 4,
  "features": {
    "points": false,
    "rewards": false,
    "redemptions": false,
    "pos": false
  },
  "plans": [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "name": "Example Monthly Club",
      "description": "Synthetic plan description",
      "price_cents": 1500,
      "billing_cadence": "monthly",
      "benefits": []
    }
  ]
}
```

The exact brand, feature, location, and plan values depend on that active
tenant's configuration. The route sends an ETag (`"tenant-config-<version>"`)
and supports `If-None-Match` with `304 Not Modified`.

For unauthenticated auth calls, send `X-Tenant-Id: demo-club` (an active slug
or tenant UUID) on every request. `GET /api/auth/methods` can be used with the
same selector and reports whether email and SMS authentication are available.
After login, the member session fixes its tenant: authenticated member routes
derive tenant and member from that session and ignore attempts to switch tenant
with `X-Tenant-Id` or a query parameter. Do not use a client-selected tenant
header as authorization.

## Authentication: native bearer session vs browser cookie

Email-code authentication is supported for both clients. The difference is
deliberate:

* **Expo/native:** omit `X-Tenvo-Member-Browser`. A successful verification
  response contains a bearer `token`; send it as `Authorization: Bearer
  <token>` on authenticated API requests.
* **Web browser:** send `X-Tenvo-Member-Browser: true` to
  `/api/auth/verify-code`, use same-origin credentials, and do not expect a
  token in JSON. The server sets an `HttpOnly`, `SameSite=Lax` cookie named
  `tenvo.member.sid` for `/api`, with a maximum lifetime of eight hours. The
  browser must not read or store this cookie itself.

The included browser member page is `/admin/?member=1&tenant=<active-slug>`.
Its same-origin API calls use `credentials: "same-origin"` and send
`X-Tenvo-Member-Browser: true`; verification returns `{ "member": ... }` with
no bearer token. Keep browser mutations same-origin. For a separately hosted
web client, configure its exact HTTPS origin in the API's allowed-origin
configuration and use credentialed fetches; do not use a wildcard credentialed
origin. Browser verification creates a separate cookie session and revokes the
temporary bearer session created for code verification. The member cookie is
not the staff `staff.sid` session.

The native bearer session is valid for up to 90 days; no token-refresh endpoint
is implemented. Store the token only in platform secure storage (for Expo,
`expo-secure-store`), never AsyncStorage, a URL, logs, analytics, or ordinary
web storage. Keep a tenant slug alongside it only as client selection state,
not as authentication. Clear the token after logout or an invalid/expired
session and ask the member to authenticate again. Do not persist the one-time
email code. A successful first email-code verification can create a member
record if that tenant/email pair did not exist; the returned profile can be
incomplete and `profileComplete` is informational.

Example native login:

```http
POST /api/auth/request-code
X-Tenant-Id: demo-club
Content-Type: application/json

{"email":"member@example.test"}
```

Normal success is deliberately generic to avoid account enumeration:

```json
{"status":"ok"}
```

It does not reveal whether the address belongs to a member. An email code is
six digits and expires after ten minutes. Only a non-production environment
explicitly configured for development code echo may include `code` in the
response; never depend on that behavior in a real client.

Verify the code:

```http
POST /api/auth/verify-code
X-Tenant-Id: demo-club
Content-Type: application/json

{"email":"member@example.test","code":"123456","deviceLabel":"Example phone"}
```

Native success (synthetic):

```json
{
  "token": "synthetic_bearer_token_not_a_real_credential",
  "member": {
    "id": "22222222-2222-4222-8222-222222222222",
    "email": "member@example.test",
    "name": "Example Member",
    "phone": null,
    "phoneVerified": false,
    "status": "active",
    "profileComplete": false
  }
}
```

Subsequent native request:

```http
GET /api/me
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
```

`GET /api/me` responds with `{ "member": <member view> }`. Native sign-out
revokes the current session:

```http
POST /api/auth/logout
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
```

Success is `204 No Content`. Do not send the browser-only
`X-Tenvo-Member-Browser` header from Expo: it exchanges authentication for a
cookie, not a native bearer token.

## Profile and phone endpoints

Member profile/auth views use the same exact member fields: `id`, `email`,
`name`, `phone`, `phoneVerified`, `status`, and `profileComplete`. Email can be
`null` for a phone-created member; `phone` can be `null`. `profileComplete` is
computed as a 2–80 character name plus a normalizable phone value; it does not
mean the phone is verified.

`GET /api/me` returns `{ "member": <member view> }`. The equivalent
`GET /api/members/:memberId` route only returns the authenticated member's own
view; a different member ID returns `403 MEMBER_FORBIDDEN`.

Update an authenticated member's name and/or an unverified contact phone:

```http
PATCH /api/me/profile
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
Content-Type: application/json

{"name":"Example Member","phone":"202-555-0136"}
```

Success is `{ "member": <member view> }`, with the exact fields above. The
server normalizes a valid North American 10/11-digit phone into `+1...`.
`name` must be 2–80 characters. Only `name` and `phone` are accepted; a
different phone cannot directly replace an already verified number. Use the
phone-link verification endpoints to change/verify that number.

Example response:

```json
{
  "member": {
    "id": "22222222-2222-4222-8222-222222222222",
    "email": "member@example.test",
    "name": "Example Member",
    "phone": "+12025550136",
    "phoneVerified": false,
    "status": "active",
    "profileComplete": true
  }
}
```

SMS sign-in availability is tenant-selected through `GET /api/auth/methods`
(with `X-Tenant-Id` before authentication); its exact response is
`{"email":{"available":true},"sms":{"available":<boolean>}}`. SMS may be
unavailable. When available, the native phone sign-in flow is:

```http
POST /api/auth/phone/request-code
X-Tenant-Id: demo-club
Content-Type: application/json

{"phone":"+12025550136"}
```

The normal successful response is `{"status":"ok"}`. Verify with the phone
string and the provider code (4–10 digits):

```http
POST /api/auth/phone/verify-code
X-Tenant-Id: demo-club
Content-Type: application/json

{"phone":"+12025550136","code":"246810","deviceLabel":"Example phone"}
```

Successful native verification returns the same `{ "token": ..., "member":
<member view> }` shape as email verification. With
`X-Tenvo-Member-Browser: true`, it instead sets the member browser cookie and
returns `{ "member": <member view> }`. A verified phone sign-in can create a
phone-only member when no eligible existing member is associated. If an
existing unverified record needs linking first, the response is `409
PHONE_LINK_REQUIRED`; sign in using its existing method and verify the phone
from that account.

For example, native success has `{"token":"<synthetic bearer token>","member":
<member view>}`; the member fields are exactly those in the email-verification
example above (with the phone verified for phone sign-in).

For an already authenticated member to link/change a phone, use bearer
authentication on both calls:

```http
POST /api/me/phone/request-code
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
Content-Type: application/json

{"phone":"+12025550136"}
```

The successful response is `{"status":"ok"}`. Then verify:

```http
POST /api/me/phone/verify-code
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
Content-Type: application/json

{"phone":"+12025550136","code":"246810"}
```

Success is `{ "member": <member view> }`, with `phoneVerified: true` and the
normalized phone. The exact returned member fields are `id`, `email`, `name`,
`phone`, `phoneVerified`, `status`, and `profileComplete`. SMS codes expire
after ten minutes; resends are subject to a
60-second cooldown. Current errors include `503 SMS_NOT_CONFIGURED`,
`503 SMS_DELIVERY_UNAVAILABLE`, `429 RESEND_COOLDOWN`, `429 RATE_LIMITED`,
`401 CODE_INVALID`, and `409 PHONE_IN_USE` (link flow). No SMS code is included
in a production response.

## Club plans and checkout

Use `GET /api/club/plans` with member bearer authentication to read active club
plans. The route is available only in club mode.

```http
GET /api/club/plans
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
```

Response:

```json
{
  "mode": "club",
  "plans": [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "name": "Example Monthly Club",
      "description": "Synthetic plan description",
      "priceCents": 1500,
      "billingCadence": "monthly",
      "benefits": [
        {"key":"member_discount","label":"Synthetic informational benefit"}
      ],
      "stripeConfigured": true
    }
  ],
  "checkoutReady": true
}
```

`stripeConfigured` is reported per plan. `checkoutReady` means at least one
listed plan is configured; it does not guarantee every plan is purchasable.
Checkout performs further server-side checks and may reject an apparently
configured plan.

Start checkout with a plan ID obtained from the authenticated tenant's response:

```http
POST /api/memberships/subscribe
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
Content-Type: application/json

{"planId":"11111111-1111-4111-8111-111111111111"}
```

Paid plan success is `201 Created`:

```json
{
  "checkoutUrl": "https://checkout.stripe.test/c/pay/example-session",
  "sessionId": "cs_test_synthetic"
}
```

`checkoutUrl` and `sessionId` above are illustrative, not usable Stripe values.
Open the returned URL in the system browser. Do not construct Checkout URLs or
treat the returned session ID as proof of payment. The server currently
restricts paid sandbox checkout to the configured Hammer club tenant and the
selected TapPass test merchant; this is not a general production billing
contract.

## Checkout return, resume, and native limitation

The current browser member flow uses the cookie session. For browser sign-in,
the API creates signed, short-lived return state bound to the initiating
browser session, tenant, member, and expiry. Checkout returns to the configured
admin origin at `/admin?member=1&checkout=return&return_state=...` after the
success route, or with `checkout=cancelled` after the cancel route. The browser
posts the returned state to:

```http
POST /api/me/checkout-return
Cookie: tenvo.member.sid=<browser-managed-cookie>
Content-Type: application/json

{"returnState":"<signed return state supplied by the browser redirect>"}
```

On valid state and the same still-valid browser session, the response is:

```json
{
  "status": "payment_pending",
  "member": {
    "id": "22222222-2222-4222-8222-222222222222",
    "email": "member@example.test",
    "name": "Example Member",
    "phone": null,
    "phoneVerified": false,
    "status": "active",
    "profileComplete": false
  }
}
```

This only restores the browser member context. It is not a payment confirmation
and does not activate membership. Missing, expired, altered, or mismatched
return state (including a replaced browser session) produces `403
CHECKOUT_RETURN_INVALID`; sign in again. The browser session itself expires
within eight hours, and return state within 20 minutes or the earlier session
expiry. Return state is not an authentication token and must not be reused as
one.

**Native limitation:** Expo bearer checkout currently receives no
`return_state`; the server only creates/validates checkout-return state for the
browser-cookie auth method. Checkout's configured success/cancel URLs lead to
the web `/admin` member page, not to an Expo scheme, universal link, or app
callback. There is no implemented native deep-link return or native
`/me/checkout-return` resume contract. Do not send a fabricated return state or
attempt the cookie-only return endpoint with a bearer token. After the system
browser returns control to the app, refresh the member state from authenticated
API endpoints; the app foregrounding is only a cue to refresh, never evidence
of payment. A verified Stripe webhook is authoritative.

## Membership status and cancellation

The member-facing club card endpoint is:

```http
GET /api/me/identification
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
```

Response (all identifiers synthetic):

```json
{
  "lookupCode": "0042",
  "qrToken": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "qrPayload": "tenvo:member:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "member": {
    "id": "22222222-2222-4222-8222-222222222222",
    "name": "Example Member"
  },
  "membership": {
    "id": "33333333-3333-4333-8333-333333333333",
    "tier": "Example Monthly Club",
    "status": "active",
    "currentPeriodEnd": "2030-02-01T00:00:00.000Z",
    "cancelAtPeriodEnd": false
  }
}
```

`membership` is `null` when no membership is present. These are the supported
member-card fields for subscription state: `status`, `currentPeriodEnd`, and
`cancelAtPeriodEnd`, along with the membership `id` and tier name. Status values
in the membership model are `active`, `past_due`, `canceled`, and `expired`;
the card view reports an otherwise-active record as `expired` once its current
period end has passed. `currentPeriodEnd` is the end of the paid coverage period.
The legacy `GET /api/me/membership` endpoint returns a raw membership database
row (or `null`) and is not a normalized client contract; prefer the card
summary above.

Four-digit `lookupCode` is a string, including leading zeroes; it is a
tenant-scoped staff lookup identifier, not a password or login credential.
Codes range `0000`–`9999` and are not recycled after member deletion. `qrToken`
is an opaque staff lookup identifier, and `qrPayload` is the exact value to
encode if the client displays a QR. Render the QR only while the pass/card view
is open and remove it when that view closes; do not expose it as an auth secret.
The staff-only lookup API accepts the raw `qrToken` or `qrPayload` in its
`qrToken` field; it is not a member endpoint.

For reference, staff club lookup uses a staff-authenticated session and accepts
exactly one of `code`, `qrToken`, or `phone` (and optionally a tenant-local event
UUID). The four-digit code must be sent as a string:

```http
POST /api/staff/club/lookup
Cookie: staff.sid=<staff-browser-managed-cookie>
Content-Type: application/json

{"code":"0042","eventId":"44444444-4444-4444-8444-444444444444"}
```

Representative synthetic response:

```json
{
  "member": {
    "id": "22222222-2222-4222-8222-222222222222",
    "name": "Example Member"
  },
  "membership": {
    "id": "33333333-3333-4333-8333-333333333333",
    "tier": "Example Monthly Club",
    "status": "active",
    "currentPeriodEnd": "2030-02-01T00:00:00.000Z",
    "cancelAtPeriodEnd": false
  },
  "eligible": true,
  "alreadyCheckedIn": false
}
```

Lookup does not record attendance; staff confirmation uses a separate
check-in endpoint. Lookup is rate-limited to 20 attempts per minute for each
staff identity and IP, within the tenant. This is a staff-dashboard contract,
not an Expo member capability.

Do not confuse these club identifiers with legacy loyalty pass IDs. Loyalty
mode has separate `/api/me/pass` and staff pass lookup routes and legacy
`publicId` identifiers; those pass/entitlement routes are restricted to loyalty
mode and are not the club card QR/code contract. There is no native Apple
Wallet/Google Wallet pass issuance endpoint in the current API.

For completeness, loyalty-only `GET /api/me/pass` returns the raw stored pass
row in `{ "pass": ... }`, or `{ "pass": null }` when no pass exists:

```http
GET /api/me/pass
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
```

Synthetic example of the current database-row JSON shape (timestamps/IDs are
illustrative):

```json
{
  "pass": {
    "id": "55555555-5555-4555-8555-555555555555",
    "tenant_id": "66666666-6666-4666-8666-666666666666",
    "member_id": "22222222-2222-4222-8222-222222222222",
    "public_id": "PASS-DEMO-0042",
    "pin": "000042",
    "rotated_at": null
  }
}
```

`public_id` is the legacy pass identifier, unique only within its tenant;
`pin` is a separate pass field and must be protected (never put it in logs,
URLs, analytics, or display it as if it were the club four-digit lookup code).
This endpoint returns a raw database row, not a versioned native-wallet pass
format. It is unavailable in club mode.

Staff-only loyalty lookup is `GET /api/staff/member-lookup?q=<phone-or-email-or-publicId>`.
Its response keys are `member`, `membership`, `entitlements`, and
`recentRedemptions`. `member` contains `id`, `name`, `email`, `phone`, `status`,
and `publicId`; `membership` is `null` or contains `id`, `status`,
`currentPeriodStart`, `currentPeriodEnd`, and `planName`; `entitlements` and
`recentRedemptions` are arrays. This route uses a staff session, not member
bearer authentication. `GET /api/staff/pass/:publicId` returns `{ "pass": ... }`
for a tenant-local public ID or `404 PASS_NOT_FOUND`; its raw pass row also
contains `membership_id` and `membership_status`. Each entitlement item has
`id`, `benefitKey`, `quantityTotal`, `quantityRemaining`, `periodStart`, and
`periodEnd`; each recent-redemption item has `id`, `membershipId`, `benefitKey`,
`quantity`, `redeemedAt`, `source`, `idempotencyKey`, `locationId`,
`locationName`, `staffId`, and `staffName` (nullable joined location/staff
values are possible).

To schedule cancellation:

```http
POST /api/memberships/cancel
Authorization: Bearer synthetic_bearer_token_not_a_real_credential
Content-Type: application/json

{}
```

Success response:

```json
{
  "status": "active",
  "cancelAtPeriodEnd": true,
  "currentPeriodEnd": "2030-02-01T00:00:00.000Z"
}
```

The request body has no cancellation fields: the endpoint selects the
authenticated member's active Stripe subscription. Cancellation is scheduled
at period end; paid access remains through `currentPeriodEnd`. The successful
cancellation response confirms Stripe accepted the schedule. The backend
persists only `cancel_at_period_end: true` on the matching membership if it is
still active before returning success. This immediate write does not change
membership `status`, `current_period_start`, `current_period_end`, or paid
access; the returned `currentPeriodEnd` remains the existing end of the paid
period. Stripe webhooks remain authoritative for subscription lifecycle and
coverage. A failed-invoice event alone does not mark the subscription
`canceled`; lifecycle status is derived from the verified Stripe subscription
state processed by webhook handling. The
cancellation response does not include a membership ID; use the identification
summary for membership details. Browser/native redirects do not update
membership state.

## Error handling

Errors normally have this JSON shape:

```json
{"error":"MACHINE_READABLE_CODE","message":"Human-readable explanation."}
```

Use the HTTP status and `error` code for behavior; show a safe message to the
member and never log bearer tokens, email codes, QR tokens, or return-state
values. Useful current cases:

| HTTP | Example code | Client handling |
| --- | --- | --- |
| `400` | `INVALID_REQUEST`, `TENANT_REQUIRED`, `INVALID_PROFILE`, `INVALID_NAME`, `INVALID_PHONE`, `PHONE_VERIFICATION_REQUIRED` | Fix request/profile input or reselect an active tenant; use the phone verification flow to change a verified number. |
| `401` | `CODE_INVALID`, `MEMBER_AUTH_REQUIRED`, `MEMBER_SESSION_INVALID` | Re-enter a valid code or clear expired/revoked native token and sign in again. |
| `403` | `FEATURE_DISABLED_IN_LOYALTY_MODE`, `CHECKOUT_RETURN_INVALID` | Feature is unavailable in the tenant's mode, or browser return cannot resume; do not retry as payment proof. |
| `404` | `PLAN_NOT_FOUND`, `ACTIVE_STRIPE_MEMBERSHIP_NOT_FOUND`, `PASS_NOT_FOUND` | Refresh tenant plans/membership or confirm the loyalty pass identifier; selected resource is unavailable. |
| `409` | `STRIPE_ONBOARDING_INCOMPLETE`, `PLAN_NOT_CONFIGURED_FOR_STRIPE`, `STRIPE_ACCOUNT_INCOMPATIBLE`, `TAPPASS_MERCHANT_ACCOUNT_MISMATCH`, `PLAN_PROGRAM_MISMATCH`, `MEMBER_CODE_CAPACITY_EXHAUSTED`, `PHONE_LINK_REQUIRED`, `PHONE_IN_USE` | Display the service message and allow retry only after state/configuration changes; link an existing phone or choose another phone when applicable. |
| `429` | `RATE_LIMITED`, `RESEND_COOLDOWN` | Back off; do not automatically loop or rapidly resend sign-in requests. |
| `502` | `STRIPE_REQUEST_FAILED` | Report checkout/cancellation could not be completed; retry only after user confirmation. |
| `503` | `CODE_DELIVERY_UNAVAILABLE`, `SMS_NOT_CONFIGURED`, `SMS_DELIVERY_UNAVAILABLE`, `SMS_VERIFICATION_UNAVAILABLE` | Authentication delivery/verification is unavailable; offer an available method or retry later. |
| `500` | `AUTH_VERIFICATION_FAILED`, `AUTH_LOOKUP_FAILED`, `INTERNAL_SERVER_ERROR` | Treat as a service failure; do not assume authentication or billing succeeded. |

Other codes may be returned as server validation and configuration evolve. A
non-2xx response is never a successful subscription or cancellation. Do not
infer a membership change from Checkout completion, the checkout return URL,
or a client-side timer.

## Expo implementation checklist

1. Configure the preview/deployment API origin as a build-time environment
   setting; never ship `localhost` as the API host.
2. Read the selected active tenant and `operating_mode` from
   `GET /api/tenant/:slug`. Send `X-Tenant-Id` for code request and verification.
3. Omit the browser-cookie header during Expo login. Store the returned bearer
   token in secure platform storage, add `Authorization: Bearer ...` to member
   calls, and send no tenant-switching header after login.
4. Fetch `/api/me/identification` after sign-in, when opening the member card,
   and when the app returns to the foreground. Treat it as the source of truth.
5. Keep `lookupCode` as a string. Use `qrPayload` unchanged only when showing
   the expanded card, and do not transmit/store QR contents in logs or analytics.
6. Open `checkoutUrl` with the system browser. There is no native checkout
   callback yet; on resume, refresh identification and show only the resulting
   server status. `active` and a future period end must come from the API, not a
   redirect.
7. Use `POST /api/memberships/cancel` only after explicit member confirmation;
   refresh identification afterward and show the returned/current period-end
   date and `cancelAtPeriodEnd`.
8. Request camera or notification permissions only if the native app adds a
   feature that needs them. The current club scan and lookup workflow is
   staff-facing, not a member Expo feature.

## Source references and accuracy notes

These implementation sources define this guide; paths are relative to the
repository root:

* `docs/club-member-integration.md` — club-mode scope, established member
  endpoints, identifiers, and native client guidance.
* `artifacts/api-server/src/routes/auth.ts` — email code request/verification,
  phone sign-in/linking, browser-mode header, logout, member profile, and
  cookie-only checkout return.
* `artifacts/api-server/src/server/member-auth.ts` — code/session lifetimes,
  code delivery behavior, and bearer session storage.
* `artifacts/api-server/src/server/member-sms-auth.ts` — phone verification,
  request cooldown/rate limits, and link vs sign-in behavior.
* `artifacts/api-server/src/server/member-browser-session.ts` and
  `artifacts/api-server/src/middlewares/auth.ts` — HttpOnly browser cookie,
  mutation protection, bearer/cookie distinction, and session-bound tenant.
* `artifacts/api-server/src/server/tenant-resolution.ts` and
  `artifacts/api-server/src/routes/tenant.ts` — public tenant selection.
* `artifacts/api-server/src/server/storage.ts` and
  `artifacts/api-server/src/shared/types.ts` — public tenant config shape.
* `artifacts/api-server/src/routes/club.ts` and
  `artifacts/api-server/src/server/services/member-identification.ts` —
  club plans, identification/card response, and allocated four-digit/QR IDs.
* `artifacts/api-server/src/routes/stripe-billing.ts`,
  `artifacts/api-server/src/server/services/stripe-billing.ts`, and
  `artifacts/api-server/src/server/member-checkout-return.ts` — checkout,
  cancellation, checkout destinations, Stripe validation, and return-state
  restrictions.
* `artifacts/api-server/src/routes/membership.ts` and
  `lib/db/src/schema/membership.ts` — legacy pass endpoints and membership
  status enum.
* `artifacts/api-server/src/config/base-urls.ts` and
  `artifacts/api-server/src/app.ts` — configured base URLs, API prefix, CORS,
  and browser credentials.
* `artifacts/api-server/admin/src/MemberPage.tsx` and
  `artifacts/api-server/admin/src/MemberClubCard.tsx` — existing browser member
  client behavior.

Important scope distinctions: browser-cookie checkout return/resume is
implemented; native deep-link return/resume is not. Native bearer login is
implemented; native secure-storage code is integration guidance, not code in
this repository. Club QR/lookup identifiers are not credentials or legacy
loyalty pass IDs. Payment activation/status changes come from verified Stripe
webhooks, not from the member client.