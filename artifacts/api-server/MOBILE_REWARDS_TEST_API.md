# Tenvo Square Sandbox synthetic rewards API — mobile contract v1

Use this contract only from beta builds of the **existing** iOS and Android apps. It is a separate synthetic Square Sandbox test service. It is not a membership, production-rewards, restaurant POS, or public-app API.

Every endpoint is mounted on the existing Tenvo API. The preview host is Replit's current application/API origin; published clients must use Tenvo's official API base configured for the build. Do not copy the preview host into a binary. Nothing in this document enables a production Square connection.

## Pair a test device

`POST /api/rewards-test/v1/pair`

JSON request:

```json
{ "code": "THE_ONE_TIME_CODE", "deviceName": "iPhone 16 beta" }
```

The platform-admin dashboard displays the pairing code once. It expires after 10 minutes, may be redeemed only once, and creates an opaque device credential with a 15–1440-minute lifetime. Code/device names are labels only; do not send customer names, email addresses, or phone numbers.

Successful pairing (`201 Created`):

```json
{
  "deviceToken": "rtest_<one-time-secret>",
  "deviceId": "dfeef03a-29bd-4a4f-a502-64945d46c0d6",
  "expiresAt": "2026-11-12T12:00:00.000Z",
  "scope": "synthetic_rewards_test_only",
  "workspaceId": "e33bc096-4d85-4a53-b05f-b33fbd4e9c08",
  "environment": "sandbox"
}
```

The credential is returned only once, stored hashed at rest, and cannot be refreshed. Store it only in iOS Keychain or Android Keystore. Never embed it in either app bundle, `Info.plist`, Android resources, source control, analytics, crash reports, or logs. Delete it from secure storage when the tester disconnects. `Authorization: Bearer <deviceToken>` is required for every device endpoint. A device token is not a staff login, membership, Square token, or credential for any other route.

## Read Square-confirmed test state

`GET /api/rewards-test/v1/status`

Example ready response (`200 OK`, all IDs below are synthetic sandbox IDs):

```json
{
  "enabled": true,
  "configured": true,
  "storageReady": true,
  "ready": true,
  "eventCursor": "0",
  "setupNeeded": [],
  "workspace": {
    "id": "e33bc096-4d85-4a53-b05f-b33fbd4e9c08",
    "label": "Synthetic rewards tester",
    "environment": "sandbox",
    "merchantId": "SYNTHETIC_SANDBOX_MERCHANT",
    "locationId": "SYNTHETIC_SANDBOX_LOCATION",
    "programId": "SYNTHETIC_SANDBOX_PROGRAM"
  },
  "points": { "available": 12, "lifetime": 24, "customerLabel": "Synthetic rewards tester" },
  "tiers": [{ "id": "SYNTHETIC_SANDBOX_TIER", "name": "Example sandbox reward", "points": 10 }],
  "activity": [{
    "id": "SYNTHETIC_SANDBOX_EVENT", "type": "ACCUMULATE_POINTS",
    "points": 12, "createdAt": "2026-11-12T11:00:00.000Z"
  }],
  "operations": []
}
```

`GET /api/rewards-test/v1/operations` returns `{ "operations": [<operation>] }`; `GET /api/rewards-test/v1/operations/:operationId` returns `{ "operation": <operation> }`. Operation history is shared only by paired devices and the platform-admin dashboard for this single synthetic workspace.

## Receive Square Sandbox loyalty updates

The status response includes `eventCursor`, a decimal string. After the initial status
snapshot, open this authenticated event stream:

```http
GET /api/rewards-test/v1/events?after=123
Authorization: Bearer rtest_<deviceToken>
Accept: text/event-stream
```

Do not send a tenant, workspace, member, customer, phone, Square account, or merchant
identifier. The server derives the paired device, synthetic workspace and Square
account from the stored device token. The token belongs only in the `Authorization`
header, never in the URL.

Responses before streaming starts: `401` for missing, expired or revoked device
authentication; `400` for invalid cursors, duplicate `after` parameters, or
client-selected tenant/workspace/account fields; `429` when reconnects exceed the
read limit; `503` for unavailable service/storage. Stop reconnecting on `401`,
delete an expired/revoked credential, and pair again. On `429` back off rather than
looping. Decimal cursors must be strings between `0` and `9223372036854775807`;
compare them with `BigInt`, never JavaScript `Number`. A valid `Last-Event-ID`
header takes precedence over `after`.

An update is an SSE message with this exact shape:

```text
id: 124
event: rewards-test.loyalty.changed
data: {"cursor":"124","eventType":"loyalty.event.created","createdAt":"2026-11-19T12:00:00.000Z","scope":"account"}
```

`scope` is `account` or `program`. The event contains no balance or point delta.
Treat it only as an invalidation: call `GET /api/rewards-test/v1/status` again and
replace the displayed Square-confirmed balance and activity with that response.
Coalesce a burst of notifications into one snapshot request. Commit a processed
cursor only after a successful snapshot refresh; retain the older cursor on
failure so reconnect can replay the invalidation.
The backend deduplicates Square event IDs before publishing them, but clients should
also ignore a cursor that is not greater than their last processed cursor.

For Expo, use an EventSource implementation that supports custom request headers
(for example `react-native-sse`) and pass the bearer token as `Authorization`.
Persist the latest cursor separately from the device credential. On a stream error
or server close, reconnect with `?after=<lastCursor>` using exponential backoff;
also accept `Last-Event-ID` if the client library sends it. The server sends a
heartbeat every 15 seconds and closes each connection after about 55 seconds.
Refresh status when the app returns to the foreground and poll status every
30 seconds while the app is active as a recovery fallback. Events received during
disconnect are replayed after the supplied cursor.

The stream is available only to an active paired device in this one Sandbox
workspace. Revoked or expired devices are closed on the next authorization check.
The same-origin platform-admin dashboard has a separate staff-authenticated stream;
device credentials cannot access that route.

When not ready, the same status fields still appear: `ready` is `false`; `setupNeeded` lists a safe setup code; `workspace` and `points` are `null` when Square cannot confirm them; and `tiers`, `activity`, and `operations` are arrays. Never convert `null`, errors, pending requests, or missing activity into a zero balance or success.

## Request a sandbox purchase or redemption

`POST /api/rewards-test/v1/operations`

All requests require a **new client-generated UUID `requestId`**, explicit `confirmed: true`, and either a purchase:

```json
{ "requestId": "8708fc45-0f5c-44ef-9030-2fb4b7c81ac1", "kind": "purchase", "amountCents": 1000, "confirmed": true }
```

or a redemption from one of the Square-returned tiers:

```json
{
  "requestId": "8708fc45-0f5c-44ef-9030-2fb4b7c81ac1",
  "kind": "redeem",
  "amountCents": 1000,
  "rewardTierId": "SYNTHETIC_SANDBOX_TIER",
  "confirmed": true
}
```

`amountCents` is an integer from `100` to `10000` ($1.00–$100.00). The device does not supply a card, customer, phone, Square merchant, location, tenant, source ID, host, or raw Square credential. The server uses its dedicated Sandbox-only payment source and its one reserved synthetic tester account. A redemption may reserve Square points until the sandbox order is confirmed.

Every operation has this exact shape:

```json
{
  "id": "9cfb497d-3471-47db-897b-4a1c3a38b314",
  "requestId": "8708fc45-0f5c-44ef-9030-2fb4b7c81ac1",
  "kind": "purchase",
  "state": "pending",
  "synthetic": true,
  "amountCents": 1000,
  "currency": "USD",
  "rewardTierId": null,
  "orderId": "SYNTHETIC_SANDBOX_ORDER",
  "paymentId": null,
  "rewardId": null,
  "errorCode": "SQUARE_UNCERTAIN",
  "createdAt": "2026-11-12T11:00:00.000Z",
  "updatedAt": "2026-11-12T11:00:00.000Z"
}
```

The response is `{ "operation": <operation> }`. Status codes:

* `200 OK`: operation state is `confirmed`. Only this combination is success.
* `202 Accepted`: operation is `pending`; Square has **not** confirmed completion. Show as pending.
* `409 Conflict`: an operation state is `failed` or `needs_review`; the response includes its full `{ "operation": <operation> }`. A `TEST_OPERATION_UNRESOLVED` error means another operation must be resolved first; the request was not accepted. Do not turn an uncertain result into success or initiate a replacement charge.
* Other `4xx`/`5xx`: `{ "error": "<safe-code>", "message": "<safe-message>" }`. If the outcome of an already-submitted operation is unknown, retrieve its status or retry using the **same** request ID and exact original request.

`POST /api/rewards-test/v1/operations/:operationId/retry` accepts `{}` and resumes a `pending` operation using its server-stored parameters and the same Square idempotency keys. It returns `200` only on Square-confirmed completion, `202` while pending, or `409` plus the operation when failed/under review. `needs_review` is deliberately not retried: do not start any new operation for that workspace until a platform administrator reconciles it. Never generate a replacement request ID merely because a request timed out.

## Disconnect and revoke

Workspace retirement also revokes all of its devices and expires unused pairing
codes. Delete revoked credentials and pair again with a new code after the admin
provisions the replacement workspace. Never carry the old workspace cursor,
saved operation IDs, reward tier IDs or requests into the new pairing. Reset
local test state when the returned `workspaceId` changes; start from its status
snapshot. Retired operations remain visible only through platform-admin history.

* `POST /api/rewards-test/v1/device/disconnect` with `{}` revokes the calling device immediately and returns `{ "disconnected": true }`. The app must then delete its stored device token.
* `POST /api/admin/rewards-test/devices/:deviceId/revoke` with `{}` lets a platform administrator revoke a device; response `{ "revoked": true }`. It takes effect on the device's next request.
* Expired/revoked device tokens receive `401`; request a new, administrator-issued one-time code to pair again. A lost credential cannot be retrieved or renewed.

All responses have `Cache-Control: no-store`. Never capture pairing codes or device tokens in logs, telemetry or crash reports. This test service cannot see or issue live memberships or read/modify other Tenvo tenants, seller connections, or members.
