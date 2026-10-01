# Club billing: selected TapPass sandbox setup

## Credential and account boundary

Tenvo billing uses an explicit TapPass sandbox credential, not the sandbox
provisioned by Replit Manage Stripe. The existing managed integration is left
attached and unchanged, but is never used as a billing fallback.

Required Replit **Secrets** (never paste values into chat):

- `TENVO_TAPPASS_SANDBOX_SECRET_KEY`: a test-mode platform secret or restricted
  key (`sk_test_…` or `rk_test_…`) from the selected TapPass sandbox.
- `TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET`: the `whsec_…` signing secret for the
  selected sandbox's connected-account webhook destination.
- `SESSION_SECRET`: the existing server-session secret; also signs
  non-authenticating checkout return state.

Non-secret development configuration:

- `STRIPE_BILLING_TEST_MODE=true` explicitly permits sandbox billing.
- `APP_BASE_URL`, `ADMIN_BASE_URL`, and `API_BASE_URL` must refer to this
  development instance, not the published app. Use the hosted HTTPS origin
  when testing browser cookies and checkout returns.

Every newly constructed billing client verifies its authenticated platform ID
before returning a usable client. It must be `acct_1UJmbgGR7kIBjgjs`.
The selected connected merchant is `acct_1UJmcvGR7keIHPVL`; checkout,
cancellation, price mapping, and signed webhook ingress reject other accounts.
Live keys, live events, missing test opt-in, and production runtime are rejected.
Missing or mismatched credentials do not trigger account/product creation.
Hosted browser sessions use Secure, HttpOnly, SameSite=Lax cookies; only explicit
localhost HTTP development requests may use a non-Secure member cookie.

### Minimum API permissions

For a restricted test key, permit the following capabilities on the platform
and, where relevant, requests scoped to the existing connected merchant:

| Capability | Minimum access | Used for |
| --- | --- | --- |
| Account information / connected Accounts | Read | Verify platform ID, merchant ID, controller terms and onboarding capabilities |
| Account Links | Write | Continue onboarding of the existing merchant, if needed |
| Products | Read | Retrieve the three approved existing products |
| Prices | Read | List/retrieve and validate existing recurring USD prices |
| Checkout Sessions | Write | Create direct connected-account subscription Checkout sessions |
| Subscriptions | Read and Write | Verify lifecycle metadata/coverage and schedule end-of-period cancellation |

Enable the corresponding connected-account permissions on the restricted key;
platform-only permissions are not sufficient for `Stripe-Account` requests.
Stripe may require related Checkout capabilities for subscription-mode session
creation; resolve any reported permission dependency within this selected test
sandbox, not by switching accounts or using a live/full-access credential.
No product/price write, account creation, application-fee, transfer, payout,
refund, or webhook-endpoint-write permission is needed by these owner controls.
Webhook signature validation uses its signing secret, not an API-key permission.
Configure the destination manually in the selected sandbox; the app does not
create or alter webhook destinations.

Permission references:
https://docs.stripe.com/stripe-apps/reference/permissions
and https://docs.stripe.com/api/connected-accounts.

## What is prepared

- Stripe Connect Standard accounts, validated for full client Dashboard access.
- Direct connected-account subscription Checkout.
- The client account pays its Stripe processing fees.
- Stripe, not Tenvo, bears payment negative-balance liability.
- No Tenvo application fee, transfer destination, or platform percentage.
- Member-controlled subscription and end-of-period cancellation.
- Signed connected-account webhooks; a verified paid invoice, not Checkout
  completion or a browser redirect, grants the paid membership period.

Account compatibility requires `controller.losses.payments = stripe`,
`controller.fees.payer = account`, `controller.stripe_dashboard.type = full`,
and `controller.requirement_collection = stripe`. Unsupported existing accounts
are rejected rather than silently moved to different liability or fee terms.

## Selected sandbox verification status

The selected TapPass platform and connected merchant have been verified using
the explicit test credential. The merchant has charge and payout capability
and the required direct-charge controller settings. Its existing active test
prices match all three approved products: $15/month Mug Club, $15/month Burger
Club, and $300/year Hammer Head VIP. No accounts, products, or prices were created.

An enabled connected-account test webhook was created on the selected platform
for this workspace's HTTPS preview at `/api/webhooks/stripe`, receiving only
`invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`, and
`customer.subscription.deleted`. The older destination was left unchanged.
Its signing secret was configured through the secure
`TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET` form; it was not exposed in chat or saved
to workspace files. Actual hosted test checkout and automatic signed lifecycle
delivery have passed in the explicitly opted-in disposable preview.
See [the verification report](tappass-sandbox-verification.md) for evidence,
cleanup, and the remaining cancellation-notice display issue.

## Future client onboarding (requires separate approval)

No live billing, production setting, existing member, or normal database was
changed during sandbox setup.

1. Review the additive club and billing migrations and account/subscription
   uniqueness in the target database. Apply them only in an approved rollout.
2. Set the tenant's operating mode to club. Explicitly install the Hammer tier
   templates for Hammer only; existing plans are not rewritten.
3. Securely configure the explicit TapPass test key and development opt-in
   above. Do not replace or modify unrelated Stripe integrations.
4. As the authenticated Hammer owner in club mode, open **Club tiers** and
   use **Verify and link selected test merchant**
   (`POST /api/admin/stripe/connect`). This links the verified existing
   merchant in Tenvo's database; it never creates a Stripe account or rewrites
   the merchant's Stripe metadata. Complete Stripe's own onboarding if required.
   The return handler retrieves and checks account compatibility, submitted
   details, charge capability, and payout capability. Merely returning to
   Tenvo does not certify the account.
5. In the **selected connected test merchant**, verify existing USD recurring prices for
   $15/month Mug Club, $15/month Burger Club, and $300/year Hammer Head VIP.
   Use **Check existing prices** and **Link existing price** in Club tiers.
   Approved products are `prod_VMar6oRCYxm91b`, `prod_VMarNhKJl1hlKV`, and
   `prod_VMasW7pG3DTwGT`, respectively. Mapping is reverified server-side;
   prices from other products, currencies, amounts or cadences are rejected.
   The controls do not provision products/prices, including the old $40 Beer Club.
   Paid templates have separate IDs and names ending in `(Paid)`; legacy free
   Mug Club plans and memberships remain unchanged and are never migrated,
   converted, subscribed or charged by installation/mapping.
6. Configure the signed connected-account webhook destination
    `/api/webhooks/stripe` and its signing credential through the named Secret.
   Required lifecycle events: `invoice.paid`, `invoice.payment_failed`,
   `customer.subscription.updated`, and `customer.subscription.deleted`.
   Checkout completion can be received but does not activate coverage.
7. Verify the full flow in this selected Stripe sandbox. This implementation
   intentionally disables production billing; a future production activation
   requires separate approved work and is not performed by these steps.

Do not publish or switch a customer to live billing as part of the development
verification runner.

## Payment lifecycle safeguards

Checkout uses a member- and tenant-scoped paid plan and validates the recurring
price inside the connected account, including USD amount and month/year cadence.
Club mode rejects complimentary activation.

Webhook handling validates connected account, tenant, member, plan, immutable
subscription binding, price, paid amount/currency, and paid coverage period.
Subscription IDs are scoped by connected account. Webhook event IDs are
idempotent and database transactions/advisory locks prevent concurrent replay.
Failed processing rolls back the receipt so a corrected/retried event can run.

Payment coverage, ineligible-status changes, and subscription scheduling have
separate ordering timestamps. Newer active scheduling updates cannot suppress a
late paid renewal. Older failures and paid periods cannot replace newer
coverage; newer failure/cancellation state prevents stale reactivation.
Same-second and out-of-order fixtures exercise these boundaries.

Cancellation sets `cancel_at_period_end`; the paid period remains eligible
until its end. Failed payments become ineligible. Checkout completion alone
creates no active membership. Expired paid coverage is ineligible even if an
old status field still reads active.

Existing subscriptions continue receiving lifecycle updates after a tenant
changes operating mode. The current mode governs new enrollment, not the
identity of an already-existing subscription. Club plans never receive
redeemable entitlements, including after a mode change. Loyalty-only paid
plans retain entitlement issuance when the tenant operates in loyalty mode.

## Verification boundaries

Billing tests inject mocked Stripe clients. Database suites run only against
disposable test databases using `node scripts/src/verify-club.mjs`.
The development preview uses synthetic paid memberships; it is not evidence
that a live Stripe account has been onboarded or that a real charge succeeded.