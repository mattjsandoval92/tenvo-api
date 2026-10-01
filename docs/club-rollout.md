# TapPass sandbox readiness

This work is sandbox-only. Production billing remains disabled. Do not publish,
apply production migrations, recreate Stripe accounts/products/prices, convert
legacy memberships, or charge existing members as part of this checklist.

1. Configure the two named sandbox Secrets and required permissions described
   in [Stripe onboarding](club-stripe-onboarding.md). Keep the separately
   provisioned managed Stripe sandbox unchanged.
2. Enable `STRIPE_BILLING_TEST_MODE=true` only in the non-production sandbox.
3. Run `node scripts/src/verify-club.mjs` for disposable-database verification.
   Use `--suite=<approved-test-file>` for a focused rerun, or `--serve` for an
   isolated synthetic preview. Stopping the preview drops its temporary DB.
   The managed development API workflow currently runs this isolated preview
   with explicit `--tappass-sandbox` opt-in, restoring only the named test key
   and webhook signing secret. Email/SMS and connector credentials stay removed.
   Restarting it recreates synthetic data and clears owner account/price mappings
   rather than accessing the normal development dataset. Production commands
   are unchanged.
4. As the tenant owner, install the distinct paid templates, verify/link only
   the selected test merchant, and map its existing verified USD prices.
   Preserve the old free Mug Club plan and memberships unchanged.
5. Configure the matching connected-account test webhook destination and signing
   secret. Verify actual test checkout, renewal, failure, duplicate-event,
   period-end cancellation and expiration behavior before calling billing ready.
   A checkout redirect never establishes paid coverage.
6. Follow [member integration](club-member-integration.md) for session-bound web
   return/resume. The web preview is not an Expo app; native checkout return
   has not been implemented or tested.

Any production release requires separate approval and a reviewed schema/data
rollout; successful sandbox checks do not authorize production changes.