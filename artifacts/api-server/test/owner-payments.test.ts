import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
const mocks = vi.hoisted(() => ({ query: vi.fn(), client: vi.fn(), mode: "sandbox" }));
vi.mock("@workspace/db", () => ({ pool: { query: mocks.query } }));
vi.mock("../src/server/stripe-client", () => ({
  getStripeClient: mocks.client,
  getTapPassBillingConfiguration: () => ({ mode: mocks.mode }),
}));
vi.mock("../src/server/services/stripe-billing", () => ({
  invoiceSubscriptionId: (i: any) => typeof i.subscription === "string" ? i.subscription : i.parent?.subscription_details?.subscription,
}));
import { ownerPayments, paymentFilters, paymentStatus, paymentTotals, safeStripeUrl } from "../src/server/services/owner-payments";
const filters = () => paymentFilters({ from: "2026-11-01", to: "2026-11-30" });
const mapping = { membership_id: "ms-1", member_id: "member-1", member_name: "Synthetic Member", plan_name: "Synthetic club", subscription_id: "sub_owned" };
const invoice = (id = "in_one", patch: Record<string, unknown> = {}) => ({
  id, number: "SYNTH-1", created: 1793577600, livemode: false, currency: "usd",
  parent: { subscription_details: { subscription: "sub_owned" } }, amount_due: 2000, amount_paid: 2000,
  amount_remaining: 0, status: "paid", attempted: true, attempt_count: 1, status_transitions: { paid_at: 1793577600 },
  hosted_invoice_url: "https://invoice.stripe.com/i/synthetic", ...patch,
});
function client() {
  const stripe = {
    accounts: { retrieve: vi.fn(async () => ({ id: "acct_owned" })) },
    invoices: { list: vi.fn(async () => ({ data: [invoice()], has_more: false })) },
    invoicePayments: { list: vi.fn(async () => ({ data: [{ id: "inpay_one", status: "paid", amount_paid: 2000, payment: { type: "payment_intent", payment_intent: "pi_owned" } }], has_more: false })) },
    charges: {
      list: vi.fn(async () => ({ data: [{ id: "ch_one", paid: true, status: "succeeded", amount_captured: 2000, amount_refunded: 0, currency: "usd", livemode: false, receipt_url: "https://pay.stripe.com/receipts/synthetic" }], has_more: false })),
      retrieve: vi.fn(),
    },
    paymentIntents: { retrieve: vi.fn(async () => ({ id: "pi_owned", status: "processing", livemode: false })) },
  };
  mocks.client.mockResolvedValue(stripe);
  return stripe;
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.mode = "sandbox";
  mocks.query.mockImplementation(async (sql: string) => ({ rows: sql.startsWith("SELECT stripe_account") ? [{ stripe_account_id: "acct_owned" }] : sql.startsWith("SELECT id FROM tenants") ? [{ id: "tenant-owned" }] : [mapping] }));
});
describe("owner payment filters and accounting", () => {
  it("defaults to 30 inclusive UTC days", () => {
    expect(paymentFilters({}, new Date("2026-11-30T23:59:59Z"))).toMatchObject({ from: "2026-11-01", to: "2026-11-30", status: "all" });
    expect(filters().end - filters().start).toBe(30 * 86400);
  });
  it.each([{ from: "2026-02-30" }, { from: "2026-11-31" }, { from: "2026-11-30", to: "2026-11-01" }, { from: "2026-01-01", to: "2026-11-30" }, { status: "invented" }, { tenantId: "other" }, { from: ["2026-11-01"] }])("rejects invalid or override filters %j", query => {
    expect(() => paymentFilters(query)).toThrow();
  });
  it("does not label processing payments failed merely because an invoice was attempted", () => {
    expect(paymentStatus({ status: "open", amount_paid: 0, attempted: true }, 0)).toBe("pending");
    expect(paymentStatus({ status: "open", amount_paid: 0, attempted: true }, 0, true)).toBe("failed");
    expect(paymentStatus({ status: "uncollectible", amount_paid: 0, attempted: true }, 0)).toBe("failed");
  });
  it.each([
    ["https://evil.example/invoice", null], ["javascript:alert(1)", null], ["http://invoice.stripe.com/a", null],
    ["https://invoice.stripe.com.evil.example/a", null], ["https://user:pass@invoice.stripe.com/a", null],
    ["https://invoice.stripe.com/a", "https://invoice.stripe.com/a"],
  ])("allowlists invoice links %s", (url, expected) => expect(safeStripeUrl(url, "invoice")).toBe(expected));
});
describe("read-only Stripe membership payments", () => {
  it("scopes every read to the selected account and local subscription; returns only allowlisted fields", async () => {
    const stripe = client();
    stripe.invoices.list.mockResolvedValue({ data: [
      invoice(), invoice("in_foreign", { parent: { subscription_details: { subscription: "sub_other" } }, secret: "DO_NOT_EXPOSE" }),
      invoice("in_unrelated", { parent: null }),
    ], has_more: false });
    const r = await ownerPayments("tenant-owned", filters());
    expect(r.payments).toHaveLength(1);
    expect(r.payments[0]).toMatchObject({ id: "in_one", member: { id: "member-1" }, amountPaid: 2000, amountRefunded: 0, status: "paid" });
    expect(stripe.invoicePayments.list).toHaveBeenCalledTimes(1);
    expect(stripe.invoices.list).toHaveBeenCalledWith(expect.objectContaining({ created: { gte: filters().start, lt: filters().end } }), { stripeAccount: "acct_owned" });
    expect(stripe.charges.list).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: "pi_owned" }), { stripeAccount: "acct_owned" });
    expect(r.payments[0].dashboardUrl).toBe("https://dashboard.stripe.com/acct_owned/test/invoices/in_one");
    expect(JSON.stringify(r)).not.toContain("DO_NOT_EXPOSE");
    expect(mocks.query.mock.calls.every(([sql]) => sql.trimStart().startsWith("SELECT"))).toBe(true);
  });
  it("does not touch Stripe when tenant has no merchant mapping", async () => {
    mocks.query.mockResolvedValue({ rows: [{ stripe_account_id: null }] });
    expect((await ownerPayments("tenant-owned", filters())).availability).toBe("not_linked");
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it("does not touch Stripe when tenant has no mapped paid memberships", async () => {
    const original = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation((sql: string) => sql.includes("FROM memberships") ? Promise.resolve({ rows: [] }) : original(sql));
    expect((await ownerPayments("tenant-owned", filters())).availability).toBe("no_memberships");
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it("rejects ambiguous tenant account mapping before reading Stripe", async () => {
    const original = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation((sql: string) => sql.startsWith("SELECT id FROM tenants") ? Promise.resolve({ rows: [{ id: "tenant-owned" }, { id: "other" }] }) : original(sql));
    await expect(ownerPayments("tenant-owned", filters())).rejects.toMatchObject({ code: "ACCOUNT_AMBIGUOUS" });
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it("rejects a different verified merchant", async () => {
    const stripe = client(); stripe.accounts.retrieve.mockResolvedValue({ id: "acct_other" });
    await expect(ownerPayments("tenant-owned", filters())).rejects.toMatchObject({ code: "ACCOUNT_UNVERIFIED" });
    expect(stripe.invoices.list).not.toHaveBeenCalled();
  });
  it("rejects live data in sandbox", async () => {
    const stripe = client(); stripe.invoices.list.mockResolvedValue({ data: [invoice("in_one", { livemode: true })], has_more: false });
    await expect(ownerPayments("tenant-owned", filters())).rejects.toMatchObject({ code: "MODE_MISMATCH" });
  });
  it("tracks gross paid, partial refunds and net independently", async () => {
    const stripe = client(); const charge = (await stripe.charges.list()).data[0];
    stripe.charges.list.mockResolvedValue({ data: [{ ...charge, amount_refunded: 500 }], has_more: false });
    const r = await ownerPayments("tenant-owned", filters());
    expect(r.payments[0].status).toBe("partially_refunded");
    expect(r.totals).toEqual([{ currency: "USD", paid: 2000, refunded: 500, netCollected: 1500, pending: 0, failed: 0, count: 1 }]);
  });
  it("fully refunded invoices retain gross paid while net becomes zero", async () => {
    const stripe = client(); const charge = (await stripe.charges.list()).data[0];
    stripe.charges.list.mockResolvedValue({ data: [{ ...charge, amount_refunded: 2000 }], has_more: false });
    const r = await ownerPayments("tenant-owned", { ...filters(), status: "refunded" });
    expect(r.payments[0].status).toBe("refunded");
    expect(r.totals[0]).toMatchObject({ paid: 2000, refunded: 2000, netCollected: 0 });
  });
  it("never converts unverifiable shared-payment refunds into zero", async () => {
    const stripe = client(); const charge = (await stripe.charges.list()).data[0];
    stripe.charges.list.mockResolvedValue({ data: [{ ...charge, amount_captured: 4000 }], has_more: false });
    const r = await ownerPayments("tenant-owned", filters());
    expect(r.payments[0].amountRefunded).toBeNull();
    expect(r.totals[0]).toMatchObject({ refunded: null, netCollected: null });
    expect(r.warnings).not.toHaveLength(0);
  });
  it("keeps currencies separate and totals match the selected filter", async () => {
    const stripe = client();
    stripe.invoices.list.mockResolvedValue({ data: [invoice("in_usd", { amount_paid: 0, amount_remaining: 2000, status: "open", attempted: false }), invoice("in_jpy", { currency: "jpy", amount_paid: 0, amount_remaining: 700, amount_due: 700, status: "uncollectible" })], has_more: false });
    stripe.invoicePayments.list.mockResolvedValue({ data: [], has_more: false });
    const r = await ownerPayments("tenant-owned", filters());
    expect(r.totals).toEqual([
      { currency: "JPY", paid: 0, pending: 0, failed: 700, refunded: 0, netCollected: 0, count: 1 },
      { currency: "USD", paid: 0, pending: 2000, failed: 0, refunded: 0, netCollected: 0, count: 1 },
    ]);
    const filtered = await ownerPayments("tenant-owned", { ...filters(), status: "failed" });
    expect(filtered.payments.map(p => p.id)).toEqual(["in_jpy"]);
    expect(filtered.totals).toHaveLength(1);
  });
  it("uses PaymentIntent failure evidence, not attempted=true alone", async () => {
    const stripe = client();
    stripe.invoices.list.mockResolvedValue({ data: [invoice("in_pending", { amount_paid: 0, amount_remaining: 2000, status: "open" })], has_more: false });
    stripe.invoicePayments.list.mockResolvedValue({ data: [{ id: "inpay_one", status: "open", amount_paid: 0, payment: { type: "payment_intent", payment_intent: "pi_owned" } }], has_more: false });
    stripe.paymentIntents.retrieve.mockResolvedValue({ id: "pi_owned", status: "requires_payment_method", livemode: false, last_payment_error: { code: "declined" } } as any);
    const r = await ownerPayments("tenant-owned", filters());
    expect(r.payments[0]).toMatchObject({ status: "failed", collectionStatus: "failed", invoiceUrl: null });
    expect(r.totals[0]).toMatchObject({ failed: 2000, paid: 0 });
  });
  it("reads all invoice pages before computing totals", async () => {
    const stripe = client();
    stripe.invoices.list.mockResolvedValueOnce({ data: [invoice("in_a", { amount_paid: 0, amount_due: 0 })], has_more: true }).mockResolvedValueOnce({ data: [invoice("in_b", { amount_paid: 0, amount_due: 0 })], has_more: false });
    expect((await ownerPayments("tenant-owned", filters())).payments).toHaveLength(2);
    expect((stripe.invoices.list.mock.calls as unknown[][])[1]?.[0]).toMatchObject({ starting_after: "in_a" });
  });
  it("does not publish incomplete totals when provider reads fail", async () => {
    const stripe = client(); stripe.charges.list.mockRejectedValue(new Error("DO_NOT_EXPOSE_PROVIDER_SECRET"));
    await expect(ownerPayments("tenant-owned", filters())).rejects.toThrow();
  });
  it("uses live dashboard links only for verified live invoices", async () => {
    mocks.mode = "live"; const stripe = client();
    stripe.invoices.list.mockResolvedValue({ data: [invoice("in_live", { livemode: true, amount_paid: 0, amount_due: 0 })], has_more: false });
    const r = await ownerPayments("tenant-owned", filters());
    expect(r.payments[0].dashboardUrl).toBe("https://dashboard.stripe.com/acct_owned/invoices/in_live");
  });
  it("unknown refund totals propagate rather than silently understating refunds", () => {
    const data = [{ currency: "USD", amountPaid: 200, amountRemaining: 0, amountRefunded: null, collectionStatus: "paid" }, { currency: "USD", amountPaid: 100, amountRemaining: 0, amountRefunded: 20, collectionStatus: "paid" }];
    expect(paymentTotals(data as any)[0]).toMatchObject({ paid: 300, refunded: null, netCollected: null });
  });
});
