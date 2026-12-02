# Live Square Loyalty pilot — mobile API contract

Production only. Members sign in with the normal SMS verification flow and send
`Authorization: Bearer <member session token>`. The tenant and member are taken
from the session; no tenant, member, phone or account parameter is accepted.
There are no earn, adjust or redeem endpoints: earning and redemption happen
only at the Square register.

## 1. `GET /api/me/square-loyalty/eligibility`
Cheap check (never calls Square). Always `200` for a signed-in member.

```ts
type Eligibility = {
  eligible: boolean;
  status: "eligible" | "not_enabled" | "member_inactive" | "phone_verification_required" | "square_unavailable";
  environment: "production";
  restaurantName: string | null;
  phoneLastFour: string | null;        // null while status is "not_enabled"
  message: string | null;              // member-facing text when not eligible
  guidance: Guidance | null;           // only when eligible
};
type Guidance = { title: string; earn: string; redeem: string; inApp: string; timing: string };
```
`not_enabled` covers both "pilot off" and "member not on the tester list";
show nothing new (hide the Square Loyalty entry) in that case.

## 2. `GET /api/me/square-loyalty`
Ineligible responses (no Square call is made):

| HTTP | `error` | when |
|---|---|---|
| 401 | `MEMBER_AUTH_REQUIRED` / `MEMBER_SESSION_INVALID` | no or expired session |
| 403 | `SQUARE_LOYALTY_NOT_ENABLED` | pilot off or member not listed |
| 403 | `MEMBER_INACTIVE` | member status not active |
| 409 | `VERIFIED_PHONE_REQUIRED` | no verified phone |
| 503 | `SQUARE_LOYALTY_UNAVAILABLE` | restaurant's Square connection not ready |

Each includes `{ error, message, eligibility }`.

Eligible but Square lookup problems (`{ error, message, temporary, accountMatch, eligibility }`).
`temporary: true` means the restaurant is still connected and a retry will likely work.

| HTTP | `error` | `accountMatch` | notes |
|---|---|---|---|
| 404 | `SQUARE_ACCOUNT_NOT_FOUND` | `"not_found"` | no Square Loyalty account uses the verified phone |
| 409 | `SQUARE_ACCOUNT_AMBIGUOUS` | `"ambiguous"` | more than one account; staff must fix in Square |
| 502 | `SQUARE_PROVIDER_UNAVAILABLE` | `null` | `temporary: true`; transient Square failure (including a Square 5xx); retry later |
| 503 | `SQUARE_RATE_LIMITED` | `null` | `temporary: true`, adds `retryAfterSeconds: number` and a `Retry-After` header. Show `message` ("Square is handling a lot of requests…"); never present it as the restaurant being disconnected or the feature being unavailable. Retry after that many seconds. |
| 503 | `SQUARE_LOYALTY_UNAVAILABLE` | `null` | `temporary: false`; connection, permission or program problem |

When Square is rate limited or briefly unavailable but this member had a
confirmed snapshot in the last 15 minutes, the server returns that snapshot
with `200`, `freshness: "stale"` and its original `syncedAt` instead of the
503/502 error.

### `200` snapshot
Square is authoritative. Field names and types are exact.

```ts
type Money = { amount: number /* integer, smallest currency unit */; currency: string /* 3 letters, default "USD" */ };
type SectionStatus = "available" | "temporarily_unavailable";

type SquareLoyaltySnapshot = {
  source: "square";
  environment: "production";
  syncedAt: string;                 // ISO time Square was actually read (older when cached/stale)
  freshness: "live" | "cached" | "stale";
  dataStatus: "complete" | "partial";
  retryAfterSeconds: number | null; // set when partial or stale; also sent as Retry-After header
  account: {
    balance: number;                // integer; always confirmed by Square when 200
    lifetimePoints: number | null;
    expiringPointDeadlines: { expiresAt: string | null; points: number | null }[];
  };
  program: {
    id: string;
    status: "available" | "inactive" | null; // null only when detailsStatus is "temporarily_unavailable"
    locationIds: string[];
    selectedLocations: { id: string; name: string | null }[]; // name null only when detailsStatus is "temporarily_unavailable"
    accrualRules: {
      accrualType: "SPEND" | "VISIT" | "ITEM_VARIATION" | "CATEGORY" | null;
      points: number | null;
      visitData: { minimumAmountMoney: Money | null; taxMode: string | null } | null;
      spendData: { amountMoney: Money | null; taxMode: string | null;
                   excludedCategoryIds: string[]; excludedItemVariationIds: string[] } | null;
      itemVariationData: { itemVariationId: string | null } | null;
      categoryData: { categoryId: string | null } | null;
      targetName: string | null;
    }[];
    rewardTiers: {
      id: string;
      name: string;
      points: number | null;
      definitionStatus: "available" | "partial" | "unavailable" | "permission_missing" | "temporarily_unavailable";
      definition: {
        discountType: string | null;
        percentage: string | null;
        amountMoney: Money | null;
        maximumAmountMoney: Money | null;
        appliesToAllItems: boolean;
        applicableCatalogIds: string[];
      } | null;
      legacyDefinition: { discountType: string | null; percentageDiscount: string | null;
                          fixedDiscountMoney: Money | null } | null;
    }[];
    promotions: {
      id: string;
      name: string;
      status: "ACTIVE" | "SCHEDULED";
      incentive: { type: string | null; points: number | null; multiplier: string | null } | null;
      availableTime: { startAt: string | null; startDate: string | null; endAt: string | null;
                       endDate: string | null; timePeriods: string[] } | null;
      triggerLimit: number | null;
      minimumSpendAmountMoney: Money | null;
      qualifyingItemVariationIds: string[];
      qualifyingCategoryIds: string[];
    }[];
    promotionsStatus: "available" | "permission_missing" | "temporarily_unavailable";
    terminology: { one: string | null; other: string | null } | null;
    expirationPolicy: string | null;
    // Added (non-breaking). "stale": program details from an earlier read are shown while
    // Square is busy. "temporarily_unavailable": rules, tiers and promotions are empty and
    // mean "unknown", not "none"; status/terminology/expirationPolicy are null.
    detailsStatus: "available" | "stale" | "temporarily_unavailable";
    detailsSyncedAt: string | null; // ISO time program details were read from Square
  };
  rewardsStatus: SectionStatus;     // when "temporarily_unavailable", the two arrays below are empty and mean "unknown", not "none"
  availableRewards: Reward[];       // rewardHistory filtered to status "ISSUED"
  rewardHistory: Reward[];
  activityStatus: SectionStatus;    // when "temporarily_unavailable", activity is empty and means "unknown"
  activity: {
    id: string;
    type: string;                   // Square event type, e.g. "ACCUMULATE_POINTS", "REDEEM_REWARD"
    createdAt: string | null;
    points: number | null;
    locationId: string | null;
    orderId: string | null;
  }[];                              // newest first, max 30, selected location only
  activityHasMore: boolean;         // always false when activityStatus is "temporarily_unavailable"
  eventCursor: string;              // digits; pass as `after` to the stream. When stale, it is the cursor
                                    // of the stored balance, so the stream replays notifications since then
  channelToken: string;             // opaque, bound to this member, valid 1 hour
  guidance: Guidance;
  eligibility: Eligibility;
};
type Reward = { id: string; tierId: string | null; points: number | null;
                status: string /* "ISSUED" | "REDEEMED" | "DELETED" | "UNKNOWN" */;
                createdAt: string | null; redeemedAt: string | null; orderId: string | null };
```
Not returned to members: Square customer name/ID, loyalty account ID, purchases, staff notes.

### Display rules
- Always show `account.balance` from a `200`. Show "updated <syncedAt>" when
  `freshness` is `"stale"`; do not label a stale balance as current.
- If `program.detailsStatus` is `"temporarily_unavailable"`, show "Reward details
  temporarily unavailable" rather than "No rewards available".
- If `activityStatus` or `rewardsStatus` is `"temporarily_unavailable"`, show
  "History temporarily unavailable" (or "Rewards temporarily unavailable") rather
  than an empty-state such as "No activity" or "No rewards". Never compute or
  fill in points or history on the device.
- Do not refetch sooner than `retryAfterSeconds` (or the `Retry-After` header)
  after a partial, stale or `SQUARE_RATE_LIMITED` response.

### Server read behavior
- The balance comes from one Square account search. It is stored once for all API
  instances and shared by the member app and the owner dashboard, keyed by
  environment, restaurant, merchant, authorization, program and a keyed digest of
  the verified phone (no phone number is stored in clear).
- A stored balance is returned as `freshness: "cached"` for up to 30 seconds, and
  only while no newer signed Square notification has arrived for that loyalty
  account, the program or the restaurant. Notifications for other members do not
  invalidate it; duplicate deliveries change nothing.
- Only one request at a time (on any instance) reads Square for the same member;
  concurrent requests wait up to 6 seconds and reuse that result. Refreshes for one
  member are at least 2 seconds apart, so a burst of notifications causes one read.
- If Square asks for a wait of 3 seconds or less, the server retries once. Longer
  rate limits are shared by all instances: no instance calls Square for that seller
  until Square's `Retry-After` (default 30 s, capped at 300 s) has passed.
- History, rewards and program details are read only after the balance, one call at
  a time, and never while the balance is stale. They cannot delay or replace the
  balance; if missing they are marked `temporarily_unavailable` (or `stale` for
  program details) and the response is `dataStatus: "partial"`.
- Program details are reused for up to 10 minutes per instance unless a program or
  restaurant notification arrives. History and rewards are reused for up to 30
  seconds per instance for the same balance confirmation.
- Eligibility and the stored Square connection are checked on every request before
  any stored data is returned. Disconnecting, reconnecting or a revoked authorization
  deletes the stored balances for the restaurant.
- A successful seller verification with Square is reused for up to 60 seconds for the
  same restaurant, merchant, environment and exact authorization; reconnects,
  disconnects, refreshes and any authorization failure end that reuse immediately.

## 3. `GET /api/me/square-loyalty/events?channel=<channelToken>&after=<eventCursor>`
Server-sent events. `Last-Event-ID` header overrides `after`.
- `401 SQUARE_LOYALTY_CHANNEL_INVALID`: token expired, forged, from another member, issued for a
  previous verified phone, or the restaurant's Square connection moved to another seller. Reload the snapshot.
- `400 INVALID_EVENT_CURSOR`.
- Same eligibility errors as the snapshot (re-checked at connect time).
- Stream: `retry: 3000`, then `event: square.loyalty.changed` with
  `id: <cursor>` and `data: {"cursor","eventType","createdAt","scope":"account"|"program"|"tenant"}`.
  Only this member's account events plus program/restaurant-wide events are sent.
  Heartbeat comment every 15 s. The server closes the stream after 55 s, or as soon as
  the member is removed, the pilot is turned off, the member becomes inactive or unverified,
  the verified phone changes, or the restaurant reconnects a different Square seller.
- Events are invalidations only: on each event, re-fetch `GET /api/me/square-loyalty`.
  Never add points from an event.

Suggested client flow: eligibility → snapshot → stream with `after=eventCursor` →
on event refetch snapshot → on close reconnect with the last `id`; on 401/403 refetch
eligibility.

## 4. Joining Square Loyalty from the app (pilot testers only)

Use when the snapshot returns `404 SQUARE_ACCOUNT_NOT_FOUND`, or whenever a tester
chooses to join. Eligibility rules are identical to the snapshot; there is no
separate switch.

### `POST /api/me/square-loyalty/enrollment`
Body must be exactly `{"confirmEnrollment": true}` and sent only after the member
taps an explicit "Join <restaurant> rewards" confirmation. Any other key (phone,
merchant, member) is rejected with `400 ENROLLMENT_CONFIRMATION_REQUIRED`.
No idempotency header is needed: the server keeps one durable operation per member,
so repeating the request from any device is always safe.

The server uses only the member's SMS-verified phone and this restaurant's
connected Square seller and active program. It searches first and links an
existing account unchanged. It creates an account only when a complete search
finds none, sending Square only the program and phone. It never changes points,
rules, marketing preferences or customer profiles, and confirmation is not
Square SMS/marketing consent.

| Status | Body `status` / `error` | App behavior |
|---|---|---|
| `200` | `status:"linked"`, `outcome:"existing_account"` | Show "Linked your existing rewards", then load the snapshot. |
| `200` | `status:"created"`, `outcome:"new_account"` | Show "You've joined", then load the snapshot. |
| `202` | `status:"pending"` + `Retry-After` | Square's answer is not confirmed yet (busy, timeout, or another device is enrolling). Repeat the same POST after `Retry-After`. Never show failure. |
| `409` | `SQUARE_ACCOUNT_AMBIGUOUS` | Several accounts use this phone; show `message` (ask staff). |
| `409` | `SQUARE_ENROLLMENT_CONFLICT` | Phone or account already linked to another member here; show `message`. |
| `409` | `VERIFIED_PHONE_REQUIRED` | Send the member to phone verification. |
| `503` | `SQUARE_RATE_LIMITED` | Retry after `retryAfterSeconds`. |
| `503` | `SQUARE_LOYALTY_UNAVAILABLE` / `SQUARE_ENROLLMENT_FAILED` | Show `message` (join at the register). |
| `502` | `SQUARE_PROVIDER_UNAVAILABLE` | Try again later. |
| `403` | `SQUARE_LOYALTY_NOT_ENABLED` / `MEMBER_INACTIVE` | Hide the feature. |

All responses include `eligibility`. Square account IDs are never returned.

### `GET /api/me/square-loyalty/enrollment`
Reads Tenvo's record only (no Square call): `{status, outcome, updatedAt, eligibility}`
where `status` is `not_started | pending | linked | created | ambiguous | failed`.
A record for a previous phone or seller reports `not_started`. Use it to resume a
pending join after the app restarts.
