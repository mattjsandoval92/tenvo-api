# Owner membership payments (read-only)

`GET /api/admin/payments` uses the existing owner/platform-admin middleware and
the staff session's selected tenant. Managers, staff, members and unscoped
platform admins cannot read it. It accepts only `from`, `to`, and `status`.
Tenant, account and subscription overrides are rejected. Responses are no-store.

## Source and isolation

No new financial tables, migrations, webhook behavior or Stripe sync are added.
The existing verified Stripe client determines sandbox versus live; development
never switches to live to compensate for missing sandbox data.

The tenant's merchant mapping must be unique. Memberships must reference that
exact account and a subscription, with tenant-consistent member and plan joins.
Stripe invoices are read from that merchant, then restricted to those local
subscription mappings before payment/refund reads or DTO projection.

All Stripe operations are reads: account retrieve, invoice list, invoice-payment
list, charge list/retrieve and PaymentIntent retrieve. No payments, refunds,
subscriptions, metadata, account mappings or local membership rows are written.
Only explicit display fields are returned, never provider objects or secrets.

## Accounting semantics

- Dates are inclusive **invoice-created UTC dates**, defaulting to the last 30
  UTC dates. Maximum range: 93 days.
- This is an invoice snapshot at fetch time, not a payout, cash-flow or
  refund-date ledger. Refunds of older invoices appear in their original
  invoice-created period.
- Amounts are integer Stripe currency minor units, never inferred from plan
  prices. Currency totals are never combined.
- Gross paid is Stripe `amount_paid` (invoice settlements, which can include
  credits/external settlement); it is not asserted to be a bank deposit.
- Pending/failed totals are outstanding `amount_remaining`, separate from paid
  amounts. An attempted invoice alone does not prove failure: an open
  PaymentIntent requiring a payment method with a last payment error, or an
  uncollectible invoice, provides failure evidence. Processing/action-required
  payments remain pending.
- Successful charge refund amounts are verified against the amount allocated by
  each paid invoice payment. Partial and full refunds retain gross paid and
  subtract refunds to show net settlement.
- For external payment records, credit-only settlements, or a payment shared
  across invoices without an unambiguous charge allocation, refunds/net are
  `null` (**unknown**, not zero). Warnings explain that refund status filters may
  be incomplete. Collection status remains separately available.
- Totals cover all records matching the applied dates and status, not a
  paginated visible subset.

## Dependencies and limits

The selected runtime needs the existing Stripe credential/account verification
and account, invoice, invoice-payment, charge and PaymentIntent **read**
permissions. Missing permissions/provider failures return a safe error, never
fabricated or partial totals.

Missing tenant mapping and missing subscription mappings have distinct empty
states. Legacy mismatched/unmapped Stripe memberships are excluded with a
warning. Historical subscriptions whose local membership has been deleted
cannot be attributed and are not displayed.

Provider pages are fully consumed, with a 500-record verification cap per
collection and bounded concurrency. If a cap is exceeded, the request fails
explicitly and asks for a narrower range; it never labels partial totals as
complete.

Receipt and finalized nonpayable invoice links are HTTPS-host-allowlisted.
Dashboard links are constructed from verified merchant, runtime mode and invoice
ID; Stripe still requires its own authorization. No embedded client secrets or
payable hosted-invoice action is exposed.

## Development verification

`node scripts/src/cbt-sandbox.mjs --payments-only` runs provider/accounting tests
and actual staff-session/tenant-isolation integration tests in a newly created,
disposable database with external credentials stripped. It never seeds or
truncates managed development or production. Square and existing membership
regressions remain separate runner modes.
