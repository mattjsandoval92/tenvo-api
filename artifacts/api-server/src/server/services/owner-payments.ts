import type Stripe from "stripe";
import { z } from "zod";
import { pool } from "@workspace/db";
import { getStripeClient, getTapPassBillingConfiguration } from "../stripe-client";
import { invoiceSubscriptionId } from "./stripe-billing";
import type { MembershipPayment, OwnerPaymentsResponse, PaymentStatus, PaymentTotals } from "../../shared/owner-payments";

const DAY = 86_400_000;
const statuses = ["all", "paid", "pending", "failed", "refunded", "partially_refunded", "draft", "void"] as const;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const instant = new Date(value + "T00:00:00Z");
  return Number.isFinite(+instant) && instant.toISOString().slice(0, 10) === value;
});
export class PaymentsError extends Error {
  constructor(readonly code: string, message: string, readonly status = 503) { super(message); }
}
export function paymentFilters(input: unknown, now = new Date()) {
  const parsed = z.object({ from: date.optional(), to: date.optional(), status: z.enum(statuses).default("all") }).strict().safeParse(input);
  if (!parsed.success) throw new PaymentsError("INVALID_FILTERS", "Use valid UTC dates and a supported payment status.", 400);
  const to = parsed.data.to ?? now.toISOString().slice(0, 10);
  const from = parsed.data.from ?? new Date(new Date(to + "T00:00:00Z").getTime() - 29 * DAY).toISOString().slice(0, 10);
  const start = +new Date(from + "T00:00:00Z"), end = +new Date(to + "T00:00:00Z") + DAY;
  if (end <= start || end - start > 93 * DAY) throw new PaymentsError("INVALID_RANGE", "Choose an inclusive date range of 1–93 days.", 400);
  return { from, to, status: parsed.data.status, start: start / 1000, end: end / 1000 };
}
export type PaymentFilters = ReturnType<typeof paymentFilters>;
type Mapping = { membership_id: string; member_id: string; member_name: string; plan_name: string; subscription_id: string };
const idOf = (value: unknown): string | undefined => typeof value === "string" ? value : value && typeof value === "object" && "id" in value && typeof value.id === "string" ? value.id : undefined;
const integer = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new PaymentsError("INVALID_PROVIDER_AMOUNT", "Stripe returned an unsupported payment amount.", 502);
  return value;
};
export function safeStripeUrl(value: string | null | undefined, kind: "receipt" | "invoice") {
  try {
    if (!value) return null;
    const url = new URL(value);
    const hosts = kind === "receipt" ? ["pay.stripe.com", "receipts.stripe.com"] : ["invoice.stripe.com", "pay.stripe.com"];
    return url.protocol === "https:" && !url.username && !url.password && hosts.includes(url.hostname) ? url.href : null;
  } catch { return null; }
}
async function collect<T extends { id: string }>(read: (after?: string) => PromiseLike<{ data: T[]; has_more: boolean }>, maximum: number) {
  const items: T[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await read(after);
    items.push(...page.data);
    if (items.length > maximum || (items.length === maximum && page.has_more)) throw new PaymentsError("RANGE_TOO_LARGE", "Too many payments to verify completely. Narrow the date range.", 422);
    if (!page.has_more) return items;
    const next = page.data.at(-1)?.id;
    if (!next || next === after) throw new PaymentsError("PROVIDER_PAGINATION", "Stripe payment pagination could not be verified.", 502);
    after = next;
  }
}

/** Refunds are read from successful charges, never inferred from invoice status. */
async function invoiceRefunds(stripe: Stripe, account: string, invoice: Stripe.Invoice) {
  if (invoice.amount_paid === 0 && invoice.status !== "open") return { refunded: 0, receipt: null as string | null, failedAttempt: false };
  const options = { stripeAccount: account };
  const payments = await collect<Stripe.InvoicePayment>(
    after => stripe.invoicePayments.list({ invoice: invoice.id, limit: 100, ...(after ? { starting_after: after } : {}) }, options), 500,
  );
  let allocated = 0, refunded = 0, receipt: string | null = null, complete = true, failedAttempt = false;
  const seen = new Set<string>();
  for (const payment of payments) {
    if (payment.status === "open" && payment.payment.type === "payment_intent" && idOf(payment.payment.payment_intent)) {
      const intent = await stripe.paymentIntents.retrieve(idOf(payment.payment.payment_intent)!, {}, options);
      if (intent.livemode !== invoice.livemode) throw new PaymentsError("MODE_MISMATCH", "Stripe payment mode does not match this workspace.", 409);
      failedAttempt ||= intent.status === "requires_payment_method" && !!intent.last_payment_error;
    }
    if (payment.status !== "paid") continue;
    let charges: Stripe.Charge[] = [];
    if (payment.payment.type === "charge" && idOf(payment.payment.charge)) {
      charges = [await stripe.charges.retrieve(idOf(payment.payment.charge)!, {}, options)];
    } else if (payment.payment.type === "payment_intent" && idOf(payment.payment.payment_intent)) {
      charges = await collect<Stripe.Charge>(after => stripe.charges.list({ payment_intent: idOf(payment.payment.payment_intent), limit: 100, ...(after ? { starting_after: after } : {}) }, options), 500);
    } else { complete = false; continue; }
    const paid = charges.filter(c => c.paid && c.status === "succeeded");
    const amount = paid.reduce((sum, c) => sum + integer(c.amount_captured), 0);
    // A payment shared across invoices has no unambiguous per-invoice refund allocation.
    if (amount !== payment.amount_paid || paid.some(c => c.currency !== invoice.currency || c.livemode !== invoice.livemode || seen.has(c.id))) { complete = false; continue; }
    allocated += amount;
    for (const charge of paid) {
      seen.add(charge.id);
      const value = integer(charge.amount_refunded);
      if (value > charge.amount_captured) throw new PaymentsError("INVALID_REFUND", "Stripe refund allocation could not be verified.", 502);
      refunded += value;
      receipt ??= safeStripeUrl(charge.receipt_url, "receipt");
    }
  }
  return { refunded: complete && allocated === invoice.amount_paid ? refunded : null, receipt, failedAttempt };
}
export function paymentStatus(invoice: Pick<Stripe.Invoice, "status" | "amount_paid" | "attempted">, refunded: number | null, failedAttempt = false): PaymentStatus {
  if (invoice.amount_paid > 0 && refunded !== null && refunded > 0) return refunded === invoice.amount_paid ? "refunded" : "partially_refunded";
  if (invoice.status === "paid") return "paid";
  if (invoice.status === "void") return "void";
  if (invoice.status === "draft") return "draft";
  return invoice.status === "uncollectible" || failedAttempt ? "failed" : "pending";
}
export function paymentTotals(payments: MembershipPayment[]): PaymentTotals[] {
  const totals = new Map<string, PaymentTotals>();
  for (const p of payments) {
    const t = totals.get(p.currency) ?? { currency: p.currency, paid: 0, pending: 0, failed: 0, refunded: 0, netCollected: 0, count: 0 };
    t.count++;
    t.paid += p.amountPaid;
    if (p.collectionStatus === "pending") t.pending += p.amountRemaining;
    if (p.collectionStatus === "failed") t.failed += p.amountRemaining;
    t.refunded = t.refunded === null || p.amountRefunded === null ? null : t.refunded + p.amountRefunded;
    t.netCollected = t.refunded === null ? null : t.paid - t.refunded;
    if (![t.paid, t.pending, t.failed, t.refunded, t.netCollected].every(n => n === null || Number.isSafeInteger(n))) throw new PaymentsError("TOTAL_OVERFLOW", "The payment totals exceed supported precision.", 422);
    totals.set(p.currency, t);
  }
  return [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export async function ownerPayments(tenantId: string, filters: PaymentFilters): Promise<OwnerPaymentsResponse> {
  const mode = getTapPassBillingConfiguration().mode;
  const result: OwnerPaymentsResponse = { mode, source: "stripe", availability: "ready", from: filters.from, to: filters.to, status: filters.status, fetchedAt: new Date().toISOString(), payments: [], totals: [], warnings: [] };
  const tenant = (await pool.query<{ stripe_account_id: string | null }>("SELECT stripe_account_id FROM tenants WHERE id=$1", [tenantId])).rows[0];
  if (!tenant) throw new PaymentsError("TENANT_NOT_FOUND", "The selected tenant was not found.", 404);
  const account = tenant.stripe_account_id;
  if (!account) return { ...result, availability: "not_linked" };
  if (!/^acct_[A-Za-z0-9]+$/.test(account)) throw new PaymentsError("ACCOUNT_INVALID", "This tenant's Stripe account mapping needs review.", 409);
  const owners = await pool.query("SELECT id FROM tenants WHERE stripe_account_id=$1", [account]);
  if (owners.rows.length !== 1 || owners.rows[0].id !== tenantId) throw new PaymentsError("ACCOUNT_AMBIGUOUS", "The Stripe account is not uniquely mapped to this tenant.", 409);
  const mappings = (await pool.query<Mapping>(`SELECT ms.id AS membership_id, m.id AS member_id, m.name AS member_name,
    p.name AS plan_name, ms.external_subscription_id AS subscription_id
    FROM memberships ms JOIN members m ON m.id=ms.member_id AND m.tenant_id=ms.tenant_id
    JOIN plans p ON p.id=ms.plan_id AND p.tenant_id=ms.tenant_id
    WHERE ms.tenant_id=$1 AND ms.payment_source='stripe' AND ms.stripe_account_id=$2
      AND ms.external_subscription_id IS NOT NULL`, [tenantId, account])).rows;
  const unmapped = await pool.query<{ count: string }>(`SELECT count(*) AS count FROM memberships
    WHERE tenant_id=$1 AND payment_source='stripe'
      AND (stripe_account_id IS DISTINCT FROM $2 OR external_subscription_id IS NULL)`, [tenantId, account]);
  if (Number(unmapped.rows[0]?.count) > 0) result.warnings.push("Some Stripe memberships lack the selected merchant/subscription mapping and are excluded. Ask an administrator to review those records; no mapping was changed.");
  if (!mappings.length) return { ...result, availability: "no_memberships" };
  const bySubscription = new Map(mappings.map(m => [m.subscription_id, m]));
  if (bySubscription.size !== mappings.length) throw new PaymentsError("SUBSCRIPTION_AMBIGUOUS", "Membership payment mappings need review.", 409);
  const stripe = await getStripeClient(); // Existing client verifies the platform account/mode.
  const verified = await stripe.accounts.retrieve(account);
  if (verified.id !== account || verified.deleted) throw new PaymentsError("ACCOUNT_UNVERIFIED", "The tenant's Stripe account could not be verified.", 409);
  const invoices = await collect<Stripe.Invoice>(after => stripe.invoices.list({
    limit: 100, created: { gte: filters.start, lt: filters.end }, ...(after ? { starting_after: after } : {}),
  }, { stripeAccount: account }), 500);
  const scoped = invoices.filter(invoice => {
    const subscription = invoiceSubscriptionId(invoice);
    return subscription && bySubscription.has(subscription);
  });
  // Bounded provider concurrency; return no partial result if a required read fails.
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, scoped.length) }, async () => {
    for (;;) {
      const invoice = scoped[cursor++];
      if (!invoice) return;
      if (invoice.livemode !== (mode === "live")) throw new PaymentsError("MODE_MISMATCH", "Stripe payment mode does not match this workspace.", 409);
      if (!/^in_[A-Za-z0-9]+$/.test(invoice.id) || !/^[a-z]{3}$/.test(invoice.currency)) throw new PaymentsError("INVALID_INVOICE", "Stripe returned an unsupported invoice.", 502);
      const mapping = bySubscription.get(invoiceSubscriptionId(invoice)!)!;
      const refund = await invoiceRefunds(stripe, account, invoice);
      result.payments.push({
        id: invoice.id, number: invoice.number, createdAt: new Date(invoice.created * 1000).toISOString(),
        paidAt: invoice.status_transitions?.paid_at ? new Date(invoice.status_transitions.paid_at * 1000).toISOString() : null,
        member: { id: mapping.member_id, name: mapping.member_name }, membershipId: mapping.membership_id,
        planName: mapping.plan_name, subscriptionId: mapping.subscription_id, currency: invoice.currency.toUpperCase(),
        amountDue: integer(invoice.amount_due), amountPaid: integer(invoice.amount_paid), amountRemaining: integer(invoice.amount_remaining),
        amountRefunded: refund.refunded, status: paymentStatus(invoice, refund.refunded, refund.failedAttempt),
        collectionStatus: paymentStatus(invoice, 0, refund.failedAttempt) as MembershipPayment["collectionStatus"],
        stripeStatus: invoice.status ?? "unknown",
        attempted: invoice.attempted, attemptCount: invoice.attempt_count, receiptUrl: refund.receipt,
        invoiceUrl: ["paid", "void"].includes(invoice.status ?? "") ? safeStripeUrl(invoice.hosted_invoice_url, "invoice") : null,
        dashboardUrl: `https://dashboard.stripe.com/${account}/${mode === "sandbox" ? "test/" : ""}invoices/${invoice.id}`,
      });
    }
  }));
  // Unknown refunds cannot truthfully match a refunded/non-refunded filter.
  const unknown = result.payments.some(p => p.amountRefunded === null);
  if (unknown) result.warnings.push("Some refund amounts could not be allocated to a single invoice (for example, shared payments, credit balances or external payment records). Unknown is not zero; refund status filters may be incomplete.");
  result.payments = result.payments.filter(p => filters.status === "all" || p.status === filters.status).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  result.totals = paymentTotals(result.payments);
  result.fetchedAt = new Date().toISOString();
  return result;
}
