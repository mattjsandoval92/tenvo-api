# TapPass sandbox verification — 2026-10-01

## Scope and isolation

- Verified platform: `acct_1UJmbgGR7kIBjgjs`.
- Verified direct-charge merchant: `acct_1UJmcvGR7keIHPVL`.
- Only synthetic members in the disposable preview were used.
- No normal development/member data or production database was modified.
- No live charges, new accounts, products, or prices; no publishing.
- Email/SMS delivery and connector identity were absent from the preview process.
- The separate managed Stripe connection and older webhook were unchanged.

## Existing catalog

| Tier | Existing product | Existing verified price | Amount |
| --- | --- | --- | --- |
| Mug Club | `prod_VMar6oRCYxm91b` | `price_1ULrfeGR7keIHPVLFU1oITce` | USD $15/month |
| Burger Club | `prod_VMarNhKJl1hlKV` | `price_1ULrg4GR7keIHPVLcszt5ok4` | USD $15/month |
| Hammer Head VIP | `prod_VMasW7pG3DTwGT` | `price_1ULrgrGR7keIHPVLeujd60MQ` | USD $300/year |

All products/prices were active and test-mode. The merchant had charges and
payouts enabled, full Dashboard access, account-paid processing fees, and
Stripe-owned payment negative-balance liability.

## Webhook

Created enabled connected-account test destination
`we_1ULtVaGR7kIBjgjsmx9dRXCP` at this workspace preview's HTTPS
`/api/webhooks/stripe`. It receives only `invoice.paid`,
`invoice.payment_failed`, `customer.subscription.updated`, and
`customer.subscription.deleted`. The signing secret was saved by the user
through the secure Secrets form, not through chat, logs, or workspace files.

## Results

| Scenario | Result and evidence |
| --- | --- |
| Actual hosted Checkout | Passed: Mug Club $15/month in Stripe Sandbox, manual Stripe test Visa, completed session and paid USD 1,500-cent test charge. |
| Same-member return/resume | Passed: returned without another login; session-bound return endpoint succeeded; reload retained the same member and membership. |
| Signed invoice activation | Passed: member had no membership before payment; automatic `invoice.paid` processing created active paid coverage. Redirect/Checkout completion did not grant it. |
| Renewal | Passed: a new Burger test-clock subscription renewed; automatic paid invoice delivery advanced the stored paid period. |
| Renewal failure | Passed: a separate new subscription's renewal declined using a Stripe test payment method; real `invoice.payment_failed` delivery changed membership to `past_due`, which is ineligible. |
| Period-end cancellation | Passed: authenticated cancellation kept coverage active with the scheduled flag; advancing the test clock to the period end changed it to canceled/ineligible. |
| Duplicate delivery | Passed: exact re-signed replay of a retrieved, already-processed real subscription event returned `duplicate: true` without applying it again. |
| Tenant rejection | Passed: a deliberately modified-tenant, re-signed subscription-event fixture was rejected; this was a negative synthetic fixture, not an event emitted by Stripe. |
| Account/live-event/signature rejection | Passed: wrong-account, live-event, and invalid-signature probes returned HTTP 400. |
| Application fees | Passed: direct connected-account test subscriptions and the hosted Checkout charge had no application fee. |
| Legacy free plan | Passed: the synthetic legacy Mug Club remained free, active, complimentary, and without a Stripe subscription. |

The hosted Checkout browser journey and test-clock lifecycle fixtures were
separate. API-created test-clock subscriptions are not claimed as hosted
Checkout proof. No locally forged paid invoice was used to establish actual
automatic delivery success.

Stripe clock readiness alone did not complete renewal collection. The recurring
invoice first entered draft state; advancing through its simulated automatic
finalization delay enabled actual collection and paid/failure event delivery.

## Cleanup

The hosted Checkout test subscription was canceled and its customer deleted
after the browser cancellation assertions. The final lifecycle run confirmed
both created subscriptions canceled, both customers deleted, and both test
clocks deleted. Earlier interrupted fixture runs were also cleaned up.
Historical sandbox invoices/charges/events remain as test audit history.
The configured test webhook remains enabled.

## Scheduled cancellation display fix and verification — 2026-10-02

The former display issue is fixed. After Stripe accepts a period-end cancellation,
the server immediately persists only `cancel_at_period_end=true`, guarded to the
same tenant, member, membership, subscription, payment source, and still-active
membership. It does not change the membership status, billing period, or access.
Webhook processing continues to synchronize Stripe lifecycle changes. Failed
Stripe cancellation requests do not change the database.

The member page now reads `cancelAtPeriodEnd`, `status`, and
`currentPeriodEnd` from the authenticated identification endpoint. It presents
the scheduled-cancellation notice and paid-through date from that server state,
retains active access only while the authoritative status is active and the
period end is in the future, and disables repeat cancellation. The ISO-formatted
period end is displayed using the member's local timezone. Canceled and expired
memberships are explicitly shown as inactive; a scheduled past-due membership
does not imply active access or regain it on checkout return.

Verification:

| Check | Result |
| --- | --- |
| Focused subscription-display and Stripe merchant-boundary unit tests | Passed: 16 tests across 2 files, including canceled, expired, past-due, scheduled, boundary-date, and unavailable-date cases. |
| Connected-member integration suite | Passed: 16 tests in an isolated temporary database. This includes fresh sign-in, browser-session restoration, scheduled cancellation state, repeated signed checkout-return/resume, and no reactivation for canceled/past-due/expired statuses. |
| Chromium browser check in the running disposable preview | Passed: an isolated synthetic member signs in; the scheduled notice, exact authoritative paid-through instant, active-through-period explanation, and disabled duplicate-cancel control all remain correct after full-page reload. Repeated reload checks for canceled, past-due, and expired states confirmed none displayed active access. The synthetic member and membership were deleted afterward. |
| API build, focused API/test typecheck, dashboard typecheck, guide delivery | Passed. Both preview guide formats returned HTTP 200. `git diff --check` passed. |

This browser display check made no Stripe API requests and created no Stripe
objects or charges. The normal member dataset and production data/settings were
not touched. Previously verified zero application fees remain unchanged; the
display regression test did not repeat or alter the payment lifecycle.

The browser check validated fresh sign-in and reload. Checkout-return state
preservation is covered by the separate signed-return integration test, not by
navigating through Checkout again. The separate Expo client is not connected or
implemented in this preview. Native deep-link checkout return/resume remains
unsupported; see the [web/Expo integration guide](tenvo-web-expo-integration.md)
for the exact current API contract and its limitations.

## Repeating verification

Start the isolated preview with
`node scripts/src/verify-club.mjs --serve --tappass-sandbox`.
Then run `node scripts/src/verify-tappass-lifecycle.mjs` against that already
running preview. It refuses production and confirms the disposable database
before writes, verifies the selected Stripe platform, discovers current plan
IDs, uses existing approved prices, and cleans up only objects created by that
run. Its output excludes authentication/secret values.

The script tests API-created clock fixtures, not browser Checkout. Hosted
Checkout requires a separate browser journey with only synthetic members and
Stripe test payment details.

Restarting the preview recreates synthetic data and clears mappings. No
successful sandbox result authorizes production billing or database rollout.