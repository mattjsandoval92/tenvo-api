# Shift4 / SkyTab integration milestone

Status: local persistent integration implemented and tested; not deployed or certified. Live traffic remains disabled.

## Approved scope

- Keep existing earning rate (1 point per eligible dollar) and reward thresholds.
- Tenvo owns member identity and points; SkyTab is the source of purchase facts.
- Staff identify a member by phone and see eligible points rewards.
- Closed purchases accrue points; refunds and voids reconcile the original award.
- Mug Club redemption authority is undecided. Do not expose, decrement, reserve, or synchronize its beer allowance, mug entitlement, or membership discount through this adapter until explicitly configured. Points rewards and subscription entitlements are separate.
- Do not build ordering, payments, menus, or gift-card systems.

## Access request

Official application: https://www.shift4.com/marketplace-partner

Company: Tenvo. Interest: Integrate with Shift4 Dine (SkyTab).
Contact: Matthew Sandoval, matt@resident.design; technical contact confirmed. User reports submitting the amended application. No partner acceptance or credentials verified.
Product category: choose the available loyalty/CRM category.
POS access: read and write, because loyalty rewards apply discounts.
POS payment processing: not part of this integration.

Proposed product description:

Tenvo is a multi-tenant branded membership and loyalty platform for restaurants. Our initial pilot is Hammer Burger, which uses SkyTab. We want to integrate through the Open Loyalty Platform so staff can look up a member by phone number, view and apply eligible points rewards, and automatically credit points when a purchase closes. Refunds and voids must reverse the associated points safely. Paid membership entitlements are a separate module and are excluded from the initial POS redemption scope. Please provide partner onboarding, sandbox access and credentials, test-location provisioning, HMAC requirements, installation/subscription event setup, certification scenarios, and the process for authorizing the pilot merchant location. Please also confirm partial-refund behavior, retry guarantees, phone lookup support on the merchant's installed version, coexistence with another membership redemption system, and any program fees or prerequisites.

Do not state that certification, merchant authorization, or an application submission has occurred until verified.

## Contract source

- Overview: https://conecto-api.shift4payments.com/docs/pos/laas.html
- Specification: https://apps-api.shift4payments.com/loyalty/givex/ola-spec
- `open-loyalty.openapi.json` is the extracted public specification snapshot, retrieved September 17, 2026. Recheck against the version supplied during onboarding.
- Five required operations: configuration, user lookup, rewards, purchase submit, purchase void.
- Immediate rewards additionally require redeem and unredeem.
- Installation must be completed before POS requests are routed. `meta.storeId` maps a Shift4 location to a tenant; never trust a client-supplied tenant identifier instead.

## Implementation sequence and acceptance criteria

1. Add authenticated incoming adapter with exact documented HMAC verification and request validation; reject unknown/uninstalled locations. Keep unavailable integration disabled.
2. Add tenant-scoped phone matching; normalize country codes and reject ambiguous matches. Never select the first duplicate phone automatically.
3. Add persistent purchase/points ledger with unique provider + location + transaction identity, atomic balance updates, and payload conflict detection. Concurrent/retried calls must not duplicate awards.
4. Account for eligible post-discount spend in integer cents, excluding taxes/tips and free items. Preserve fractional accrual without floating-point drift. Confirm provider fields and rounding in sandbox.
5. Add points reward reservation/commit/release with tenant/location/item eligibility and atomic sufficient-balance checks. Exclude all Mug Club benefits.
6. Handle void-before-submit, repeated void, partial refund, and refund after points have been spent without silently discarding required reversals. Confirm partial-refund semantics with Shift4 before enabling.
7. Add owner-visible connection state, last successful synchronization, transaction/points audit history, and actionable failures. Logs must not contain credentials or raw customer data.
8. Verify fixtures against provider schemas; test cross-tenant lookup, tampered authentication, repeated/concurrent purchase, reward double-spend, cancellation, and refund. These local tests do not substitute for certification.
9. Provision sandbox, certify, authorize Hammer location, then run supervised real purchase/redemption/refund before customer rollout.

The current backend's PosAdapter remains manual-only. The existing app demo ledger is not a production transaction ledger and must not be connected directly to POS traffic.

## Local implementation status (September 18, 2026)

Implemented five incoming operation routes under `/api/integrations/shift4/v1/`, with exact-byte HMAC verification, a ten-second timestamp window, and stable replay receipts. The domain adapter is wrapped in PostgreSQL transactions. Exclusive location and tenant row locks serialize writes across processes and registers; balance changes, purchase identity, receipts, and audit events commit together.

Member lookup uses existing Tenvo member records. Member IDs and balances remain tenant-scoped. Inactive accounts cannot earn or redeem, but their original purchases can still be refunded. Duplicate phone matches are rejected. Balances retain hundredths of a point; taxes and tips are excluded. Existing demo points are not imported or treated as real earned balances.

Added:
- Owner dashboard **POS connection**: location readiness, last success, last failure, latest 50 operations and point changes. Manager-or-higher access uses the authenticated tenant context.
- `GET /api/member/points`: authenticated member balance and activity. Tenant/member query parameters cannot override the session. Wiring the member app's visible demo rewards screen to this endpoint remains a separate step; this milestone does not claim that the mobile UI already displays live POS balances.
- `lib/db/migrations/20260918_shift4.sql`: additive schema for connections, ledger snapshots, replay receipts and audit events.

Validation: 29 tests passed, including eight PostgreSQL integration tests covering concurrent duplicate purchases, competing redemptions at two locations, repeat refunds, persistence across service invocations, disabled locations, request authentication, tenant spoofing, and member deactivation. Backend/test TypeScript checks and backend/dashboard production build passed.

### Local test procedure

Use a disposable PostgreSQL database. Apply the existing schema with the database workspace's `drizzle-kit push`, then run from `artifacts/api-server`:

```
DATABASE_URL=<disposable-database> SHIFT4_TEST_DATABASE=true ./node_modules/.bin/vitest run test/shift4-local.test.ts test/shift4-auth.test.ts test/shift4-persistent.test.ts
```

The database suite is skipped without the explicit test flag. It creates and removes unique synthetic tenants and members. Never point it at production.

### Deployment and activation gates

1. Apply the additive migration to the intended environment before deploying the new API/dashboard. No migration or deployment has been performed against Replit production.
2. Leave `SHIFT4_ENABLED` unset/false. Store partner-issued `SHIFT4_CLIENT_ID` and `SHIFT4_CLIENT_SECRET` only as environment secrets. HMAC source: https://conecto-api.shift4payments.com/docs/overview/authentication.html . Validate signing against partner fixtures before activation.
3. Provision verified `store_id` → `tenant_id` mappings in `shift4_connections`. Every location defaults to disabled, uninstalled and uncertified. There is intentionally no public enrollment or activation endpoint. All three flags plus the global gate must pass. Do not set these based on a submitted application alone.
4. Configure only approved points rewards with their verified POS SKU, ID, display name and existing point cost. Never add membership entitlements to this catalog.
5. Complete sandbox verification and required installation/certification before a supervised pilot purchase/redemption/refund.

### Remaining provider-dependent limitations

The conservative normalizer accepts single-quantity, unmodified items with reconciled totals. Modifiers, service charges, ticket-level discounts/rewards and uncertain totals are rejected. Net-price assumptions and eligible item exclusions require actual merchant fixtures. Full purchase void is supported; partial refunds and void-before-submit reconciliation are not implemented. The published void request contains no refund amount. Do not activate a merchant until these purchase/refund scenarios are agreed and supported.

Reward offers expire after 15 minutes and spend points only when the purchase commits. They do not reserve points in advance; competing offers may fail at commit if another purchase spent the balance. Immediate redemption/unredemption is not implemented. Full refunds restore redeemed points; negative point debt is preserved and later earning pays it down. Confirm these policies during sandbox acceptance.

The tenant ledger is initially one transactional JSON snapshot per tenant. This provides correctness for the local pilot but is not a high-volume final storage design. Normalize/archive purchase state and establish retention/monitoring before broad rollout. Unsigned/unknown-location traffic is rejected without trusting its tenant identity; it is not included in a tenant's transaction history. Subscription installation/uninstallation callbacks still require partner onboarding.

Mug Club benefits remain entirely separate. No paid beer allowance, mug entitlement or membership discount is read or changed by this integration.