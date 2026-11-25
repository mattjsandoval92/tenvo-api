# Rewards-test webhook release checklist

## Development result

The tenant event table and the separate Sandbox-only Rewards event table have been
created in managed development. Existing tenant, member, membership, entitlement,
synthetic workspace and operation fingerprints matched before and after DDL.
No production migration, publishing, or provider balance mutation was performed.

The backend and dashboard were rebuilt/restarted. Verification passed:

- 17 isolated Rewards integration tests, including signed HTTP delivery, duplicate
  rejection, two paired devices, cursor replay, and authorization boundaries.
- 7 webhook unit tests and 2 dashboard event/fallback refresh tests.
- 67 existing Square/provider/UI regression tests.
- Application and test TypeScript checks.

Provider responses in integration tests are mocked. They are not real Square
webhook delivery evidence. Signed-in browser layout was not exercised; the preview
capture showed sign-in. The separately maintained Expo source was not changed.

## Token ownership and subscription alignment

Square Sandbox `POST /oauth2/token/status` returned HTTP 200 on 2026-11-19:

- Rewards token client ID: `sandbox-sq0idb-Tm7ATYKLPTeEN1DOLfFOGw`
- Merchant ID: `MLSSRN7E319K5`
- Configured Tenvo Loyalty OAuth client ID: `sandbox-sq0idb-Jb22T6EROvE2Uwb9SRfX_Q`

The token belongs to a different application ID. The endpoint does not disclose
that application's display name or organization owner. Do not infer them.
No token or signature key belongs in this document.

## Safe controlled release

1. Locate the Rewards token's application in Square Developer Dashboard. Confirm
   its Sandbox subscription covers the eight loyalty event types. Its exact
   notification URL and signature key must match the private Sandbox settings.
   If the subscription moves between applications, its signature key may change:
   update only the appropriate private Sandbox configuration. Leave Production
   credentials and live rewards unchanged.
2. Use the existing deployment's public API origin; do not register a development
   preview URL. Deployment metadata currently reports public visibility.
3. In Publish, review the development-to-production schema diff. Expect additive
   event tables/indexes if absent. Stop on unexpected drops, renames, changes to
   member/billing tables or data overwrite. Do not select overwrite data. No DDL
   belongs in the application startup or production build.
4. Only after explicit approval, publish the server/dashboard through the normal
   Publish flow. Production schema application remains owned by that flow.
5. Adopt MOBILE_REWARDS_TEST_API.md in the existing beta Expo app: bearer-authenticated
   events, snapshot invalidation, cursor replay, foreground and polling recovery.
   Do not change the public membership build.
6. For a real webhook acceptance test, pair two beta clients, record their starting
   cursors, and perform one explicitly authorized synthetic Sandbox action.
   Confirm a signed durable receipt, SSE on both clients and the admin dashboard,
   then a Square snapshot matching the provider balance. Replay the same event and
   confirm no second receipt or balance effect. Disconnect/reconnect and confirm
   cursor recovery. Polling agreement alone is not a webhook pass.

Do not claim hosted delivery or native adoption complete until step 6 succeeds.

## Controlled merchant migration

The platform-admin Rewards tester now includes **Sandbox account migration**:

1. While the old Sandbox credentials are still configured, select **Reconcile
   existing operations (read only)**. This verifies persisted orders, payments,
   reward redemption and earning evidence without creating/retrying any provider
   transactions. Missing or ambiguous proof remains pending/needs-review.
2. Retirement stays blocked until all unresolved operations are reconciled and
   no operation lease or workspace worker is active. There is no force override.
   If credentials were changed too early, restore the old dedicated Sandbox
   configuration privately before reconciling. Do not use the new merchant to
   resolve old operations.
3. Type **RETIRE**, then select **Retire synthetic workspace**. This retains the
   workspace, operation and event rows; timestamps retirement; revokes devices;
   expires pairing codes; and releases the active-workspace key transactionally.
   Streaming clients close on the next authorization/workspace check.
4. Privately update the dedicated Rewards-test token, merchant/location and
   matching Sandbox webhook configuration to the verified Tenvo Loyalty Default
   Test Account. Never replace the production seller OAuth connection.
5. Select **Prepare isolated workspace**. Provisioning refuses any retired
   merchant, creates a new workspace/provisioning key, and searches/creates only
   the reserved synthetic account under the new verified program. It copies no
   balances or provider identifiers. Issue fresh pairing codes.
6. **View preserved history** remains available for retired workspaces. Old
   requests cannot be retried against a new workspace; clear only their local
   tab copy after retirement, not the server ledger.

Admin endpoints (platform-admin session, same-origin POST, no device access):

- `GET /api/admin/rewards-test/migration`
- `GET /api/admin/rewards-test/workspaces/:id/history`
- `POST /api/admin/rewards-test/workspaces/:id/reconcile` with `{"confirmed":true}`
- `POST /api/admin/rewards-test/workspaces/:id/retire` with `{"confirmed":true}`

Admin operation submissions now send `workspaceId` as a generation precondition,
not a selectable merchant. After any retirement, legacy admin submissions
without it are rejected. Paired-device identity remains token-derived.

Additional additive schema: nullable `retired_at` and `retired_by` on
`rewards_test_workspaces`, represented in Drizzle and
`20261120_rewards_test_retirement.sql`. These columns were applied only to managed
development. No startup/build DDL was added. Production read-only inspection
found both webhook event tables and retirement columns absent: review their
additions in the Publish diff and never choose database overwrite.

The inspected Publish diff contains 12 additive statements and reports no
structural data loss, removals, truncation, compatibility flags or warnings.
Recheck the diff at actual publication if other changes land first.

Migration verification: 19 isolated Rewards integration tests, 7 webhook unit
tests, 4 dashboard/migration UI tests and 67 existing Square regressions passed
(97 total). Application/test typechecks and the production build passed.
Disposable test databases were removed. New tests cover history retention,
fresh provider identifiers, revocation, late old-merchant events, workspace lock
contention, uncertain-operation blocking, read-only reconciliation, stale
requests, role/origin rejection and unchanged protected-table fingerprints.
The development health endpoint returned 200 and unauthenticated migration
access returned 401. Screenshot verification reached mobile sign-in only;
signed-in phone/tablet/desktop visual layout was not browser-tested.

The deployment logs still show 404 responses for the webhook routes in the
currently published build. Development verification is not evidence that the
new routes or schema are already live.

## Hammer Burger pilot readiness (read-only inspection)

The production connection metadata reports connected, unexpired, LOYALTY_READ
present, one selected location, and an available existing program. No token,
OAuth row, rules or balances were modified. This is stored metadata, not a fresh
provider verification.

The owner/admin Square panel already has a verified-member lookup and displays
Square-confirmed balance, existing accrual rules, tiers and expiration policy.
The member API at `GET /api/me/square-loyalty` derives tenant and verified phone
from the session and is production-only. Both read paths require the same
connected application's identity, a valid token and a valid selected location.
They fail rather than creating an account or fabricating a zero balance.

Remaining pilot gates: publish additive event schema and code only after
approval; verify the selected member's verified phone matches one existing Square
account; perform a read-only owner/member lookup against the provider; adopt the
member response in the separately maintained native app. Do not use a production
purchase, redemption, point adjustment or OAuth reconnect as a readiness test.

## Merchant migration result (2026-11-25)

Production's old workspace (merchant `MLSSRN7E319K5`, 9 confirmed operations) was
reconciled and retired by a platform admin; history is preserved. The dedicated
Sandbox token now reports Tenvo Loyalty's app and merchant `MLC1W30HAQFXZ`
(location `LA3YAVXT8HRWQ`, program `93e840fe-…`).

Prepare isolated workspace failed in production because Square's account search
returns `{}` when there are no matches and the code required an array. Fixed: a
missing array means zero matches (a cursor still blocks creation), and an
unreadable 2xx body is now `SQUARE_UNCERTAIN` rather than an empty result. Mocks
now omit empty arrays like Square. Development was retired/provisioned against the
new Sandbox merchant and created the reserved synthetic account; after republish,
production provisioning will find and adopt that same account.

The Sandbox subscription "Tenvo Loyalty sandbox sync" is enabled for the eight
loyalty event types at `https://tenvo.app/api/webhooks/square/sandbox`; the live
receiver accepted its signed deliveries with HTTP 200.
