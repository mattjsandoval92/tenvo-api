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

Eligible but Square lookup problems (`{ error, message, accountMatch, eligibility }`):

| HTTP | `error` | `accountMatch` |
|---|---|---|
| 404 | `SQUARE_ACCOUNT_NOT_FOUND` | `"not_found"` |
| 409 | `SQUARE_ACCOUNT_AMBIGUOUS` | `"ambiguous"` |
| 502 | `SQUARE_PROVIDER_UNAVAILABLE` | `null` |
| 503 | `SQUARE_LOYALTY_UNAVAILABLE` | `null` |

`200` snapshot (Square is authoritative; re-read on every call):
```ts
type Money = { amount: number; currency: string };   // amount in cents
type Snapshot = {
  source: "square"; environment: "production"; syncedAt: string;
  account: { balance: number; lifetimePoints: number | null;
             expiringPointDeadlines: { expiresAt: string | null; points: number | null }[] };
  program: {
    id: string; status: "available" | "inactive"; locationIds: string[];
    selectedLocations: { id: string; name: string }[];
    accrualRules: { accrualType: "SPEND" | "VISIT" | "ITEM_VARIATION" | "CATEGORY"; points: number;
                    spendData?: { amountMoney: Money; ... }; visitData?: { minimumAmountMoney?: Money; ... };
                    targetName: string | null; ... }[];
    rewardTiers: { id: string; name: string; points: number | null;
                   definitionStatus: "available" | "partial" | "unavailable" | "permission_missing";
                   definition: { discountType: string | null; percentage: string | null; amountMoney: Money | null;
                                 maximumAmountMoney: Money | null; appliesToAllItems: boolean;
                                 applicableCatalogIds: string[] } | null;
                   legacyDefinition: object | null }[];
    promotions: { id: string; name: string; status: "ACTIVE" | "SCHEDULED"; incentive: object | null;
                  availableTime: object | null; triggerLimit: number | null;
                  minimumSpendAmountMoney: Money | null; ... }[];
    promotionsStatus: "available" | "permission_missing" | "temporarily_unavailable";
    terminology: { one: string; other: string } | null;
    expirationPolicy: object | string | null;
  };
  availableRewards: Reward[];   // status ISSUED
  rewardHistory: Reward[];
  activity: { id: string; type: string; createdAt: string | null; points: number | null;
              locationId: string | null; orderId: string | null }[];   // newest first, max 30
  activityHasMore: boolean;
  eventCursor: string;          // numeric string; pass as `after`
  channelToken: string;         // opaque, bound to this member, valid 1 hour
  guidance: Guidance;
  eligibility: Eligibility;
};
type Reward = { id: string; tierId: string | null; points: number | null; status: string;
                createdAt: string | null; redeemedAt: string | null; orderId: string | null };
```
Not returned to members: Square customer name/ID, loyalty account ID, purchases, staff notes.

## 3. `GET /api/me/square-loyalty/events?channel=<channelToken>&after=<eventCursor>`
Server-sent events. `Last-Event-ID` header overrides `after`.
- `401 SQUARE_LOYALTY_CHANNEL_INVALID`: token expired, forged or from another member, so reload the snapshot.
- `400 INVALID_EVENT_CURSOR`.
- Same eligibility errors as the snapshot (re-checked at connect time).
- Stream: `retry: 3000`, then `event: square.loyalty.changed` with
  `id: <cursor>` and `data: {"cursor","eventType","createdAt","scope":"account"|"program"|"tenant"}`.
  Only this member's account events plus program/restaurant-wide events are sent.
  Heartbeat comment every 15 s. The server closes the stream after 55 s, or as soon as
  the member is removed, the pilot is turned off, or the member becomes inactive or unverified.
- Events are invalidations only: on each event, re-fetch `GET /api/me/square-loyalty`.
  Never add points from an event.

Suggested client flow: eligibility → snapshot → stream with `after=eventCursor` →
on event refetch snapshot → on close reconnect with the last `id`; on 401/403 refetch
eligibility.
