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
