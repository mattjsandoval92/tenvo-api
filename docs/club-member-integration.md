# Club-only mode: member and staff integration

## Scope

Club mode is selectable per tenant; existing tenants default to `loyalty`.
It supports paid membership identification and explicit popup attendance only.
Benefits are descriptive text, not redeemable balances. There is no club points
ledger, reward redemption, POS redemption, discount application, beer allowance,
or monthly burger redemption implementation.

Staff do not enroll, comp, or activate memberships. Members enroll themselves;
verified Stripe payments determine eligibility.

## Tenant and authentication

API paths below begin with `/api` on the Tenvo API origin. Public authentication
requires `X-Tenant-Id: <tenant slug or UUID>`. After authentication, the member
bearer token determines the tenant; a client cannot change tenants by changing
headers. Staff routes require the existing authenticated staff session.

1. `POST /api/auth/request-code` with `{ "email": "member@example.test" }`.
2. `POST /api/auth/verify-code` with `{ "email": "...", "code": "123456" }`.
3. Keep the returned `token` out of URLs and logs.
4. Send `Authorization: Bearer <token>` to member endpoints.
5. `POST /api/auth/logout` revokes the session.

Read `GET /api/tenant/:slug` for `operating_mode`, `config_version`, and the
mode-specific public plans. Settings changes increment the config version.
Club-only clients must not request legacy points, passes, or entitlements.

## Web member experience

The included `/admin/?member=1&tenant=<slug>` page uses email-code sign-in.
Browser sign-in uses an opaque, short-lived HttpOnly cookie backed by a hashed
server-side session; it presents the member card, lists paid tiers, redirects
to Checkout, and requests cancellation at period end. Reloading restores the
same server-authenticated session for up to eight hours. Checkout success and
cancellation carry signed, non-authenticating return state that expires after
20 minutes and is bound to the initiating session, tenant and member.
Tampering, expiry, missing state or a replacement login prevents return/resume.
Neither a redirect nor repeated returns activate a membership. Cookies and
bearer tokens never appear in return URLs or browser storage.

`MemberClubCard` accepts `apiBase`, `tenantSlug`, `getToken`, `expanded`, and
`onExpandedChange`. `getToken` must have a stable identity (for example
`useCallback`). The QR SVG must exist only while the card is expanded.

## Expo integration (separate client work)

No Expo application is present or modified in this project. Use the same API:

The web preview is not an Expo connection. Expo continues using its bearer
session/API contract; a native checkout deep-link return/resume screen has not
been implemented or tested here.

- Store the member session in platform secure storage, not AsyncStorage.
- Load `GET /api/me/identification` after sign-in and when the card is opened or
  the app returns to the foreground.
- Render the four-digit `lookupCode` as a string, never as a number.
- Mount a QR renderer only in the expanded card, using `qrPayload` unchanged;
  unmount it when collapsed. Do not place the QR on the home screen.
- Open the returned Checkout URL using the system browser. After returning,
  reload the identification/membership state; a deep link is not payment proof.
- Request notification/camera permissions only if the native client actually
  adds those capabilities. Staff scanning remains in the web dashboard.

Configure the correct Tenvo API origin and allowed origins for a separately
hosted web client. Never use localhost URLs in distributed clients.

## Member endpoints

`GET /api/me/identification` returns:

```json
{
  "lookupCode": "0007",
  "qrToken": "<opaque token>",
  "qrPayload": "tenvo:member:<opaque token>",
  "member": { "id": "<uuid>", "name": "Member name" },
  "membership": {
    "id": "<uuid>",
    "tier": "Mug Club",
    "status": "active",
    "currentPeriodEnd": "<ISO timestamp>",
    "cancelAtPeriodEnd": false
  }
}
```

`membership` may be null. The code identifies a member for authenticated staff;
it is not a login code. QR contains no name, phone, email, or authentication
credential. Both identifiers remain tenant-scoped.

Codes range from `0000` to `9999`; reservations survive member deletion.
The API returns `409 MEMBER_CODE_CAPACITY_EXHAUSTED` once all codes have been
reserved for that tenant. Do not silently issue longer codes or recycle codes.

- `GET /api/club/plans` returns `{mode, plans, checkoutReady}`.
- `POST /api/memberships/subscribe` accepts `{planId}` and returns
  `{checkoutUrl, sessionId}`. Checkout readiness requires a configured connected
  account and an account-local recurring Stripe price.
- `POST /api/memberships/cancel` schedules cancellation at the paid period end.
  Paid access remains available until the verified period ends.

## Staff popup flow

1. `GET /api/staff/club/events`: choose an event belonging to the staff tenant.
2. `POST /api/staff/club/lookup`: send exactly one of `{code}`, `{phone}`, or
   `{qrToken}`, plus optional `eventId`. A scanned `tenvo:member:...` payload
   is accepted in `qrToken`.
3. Show `member.name`, membership tier, status, period end, `eligible`, and
   `alreadyCheckedIn`. A lookup or scan records no attendance and awards nothing.
4. Staff explicitly confirms:
   `POST /api/staff/club/check-ins` with `{eventId, memberId, confirm:true}`.
5. Show the persisted check-in. Duplicate submissions return the existing
   record with `duplicate:true`, never a second attendance record.

Lookup is rate-limited by authenticated staff and IP within the tenant.
Ambiguous phone matches fail rather than choosing the first member.
Only active, unexpired paid club memberships qualify. Inactive members,
unpaid/ineligible memberships, and cross-tenant member/event IDs are denied.

Managers can use `GET /api/admin/club/attendance?eventId=<uuid>` for totals,
member names, tiers, check-in time, and the staff identity. The dashboard
provides an event filter and CSV export.

## Owner setup

Set `operatingMode` to `club` in Settings. Existing loyalty plans and historical
data are preserved, not converted. Owner-only
`POST /api/admin/club/hammer-tiers` installs new Hammer templates explicitly,
only for the Hammer tenant. Conflicting existing names cause an error;
the operation never overwrites an existing plan.

The templates are Mug Club ($15/month), Burger Club ($15/month), and
Hammer Head VIP ($300/year). VIP includes both clubs and replaces the 10%
discount with 15%. Other discounts and happy hour are excluded. Merch and
member-event details remain TBD. All benefits are informational.

Stripe setup and lifecycle verification are described in the accompanying
billing documentation. No live account, price, subscription, or deployment
should be created as part of isolated development verification.

## Isolated verification and preview

Run `node scripts/src/verify-club.mjs` to create a disposable PostgreSQL
database, install the schema and raw migrations, run the relevant suites with
external delivery/Stripe credentials removed, then force-drop the database.
The runner refuses production runtime use. Existing development data is not
used as a test fixture.

After building the API, `node scripts/src/verify-club.mjs --serve` creates a
separate synthetic sandbox and serves it on port 8080 for the dashboard. Stop
the process normally (Ctrl+C or SIGTERM) to drop the sandbox database. A forced
kill can bypass cleanup; verify and remove the specific database name printed
at startup if that occurs. Do not run the regular API workflow
at the same time on that port. Development email-code echo is enabled only
inside this synthetic preview process; delivery credentials are removed.
The default sandbox does not call Stripe or activate an external subscription.
The explicit `--serve --tappass-sandbox` option restores only the two named
TapPass test credentials into the disposable API process. Both must be complete
and configured before startup; the option is refused without `--serve` or in
production. Test suites still receive no external credentials. Email/SMS delivery
and connector identity remain removed even with this option.

The managed development preview currently uses this explicit option for
approved test-mode checkout and lifecycle verification. All tenant/member data
is still disposable. Restarting the preview recreates synthetic IDs and clears
owner account/price mappings; repeat the verified owner setup before checkout.
Live billing remains disabled.

The new migrations are not automatically applied to existing development or
production databases by this verification runner. Review both club and billing
migrations and existing connected-account uniqueness before any separately
approved rollout. Existing tenant modes default to loyalty; Hammer templates
are installed only by an explicit owner action.