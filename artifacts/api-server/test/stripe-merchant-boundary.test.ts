import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { PgDialect } from "drizzle-orm/pg-core";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@workspace/db", () => ({ db: { execute } }));
import {
  cancelSubscriptionAtPeriodEnd,
  createSubscriptionCheckout,
  type StripeBillingClient,
} from "../src/server/services/stripe-billing";

const accountId = "acct_1UJmcvGR7keIHPVL";
function client() {
  const retrieve = vi.fn();
  const create = vi.fn();
  const update = vi.fn().mockResolvedValue({});
  return {
    stripe: {
      accounts: { retrieve },
      checkout: { sessions: { create } },
      subscriptions: { update },
    } as unknown as StripeBillingClient,
    retrieve, create, update,
  };
}
const checkoutRecord = {
  stripe_account_id: accountId, stripe_onboarding_complete: true,
  operating_mode: "club", program: "club", stripe_price_id: "price_Synthetic",
  price_cents: 1500, billing_cadence: "monthly", slug: "hammer-burger",
  plan_name: "Mug Club (Paid)",
};
const cancellationRecord = {
  id: "membership-fixture", stripe_account_id: accountId,
  external_subscription_id: "sub_Synthetic", slug: "hammer-burger",
  current_period_end: new Date(Date.now() + 86400000),
};

beforeEach(() => vi.resetAllMocks());
describe("member sandbox merchant and tenant boundary", () => {
  it("rejects wrong merchant checkout before provider calls", async () => {
    execute.mockResolvedValue({ rows: [{ ...checkoutRecord, stripe_account_id: "acct_other" }] });
    const fake = client();
    await expect(createSubscriptionCheckout("tenant", "member", "plan", fake.stripe))
      .rejects.toMatchObject({ code: "TAPPASS_MERCHANT_ACCOUNT_MISMATCH" });
    expect(fake.retrieve).not.toHaveBeenCalled();
    expect(fake.create).not.toHaveBeenCalled();
  });
  it("rejects another tenant even if its stored account ID matches", async () => {
    execute.mockResolvedValue({ rows: [{ ...checkoutRecord, slug: "other-tenant" }] });
    const fake = client();
    await expect(createSubscriptionCheckout("other", "member", "plan", fake.stripe))
      .rejects.toMatchObject({ code: "HAMMER_CLUB_TENANT_REQUIRED" });
    expect(fake.retrieve).not.toHaveBeenCalled();
  });
  it("rejects loyalty checkout and complimentary club plans", async () => {
    const fake = client();
    execute.mockResolvedValue({ rows: [{ ...checkoutRecord, operating_mode: "loyalty", program: "loyalty" }] });
    await expect(createSubscriptionCheckout("tenant", "member", "plan", fake.stripe))
      .rejects.toMatchObject({ code: "HAMMER_CLUB_TENANT_REQUIRED" });
    execute.mockResolvedValue({ rows: [{ ...checkoutRecord, price_cents: 0 }] });
    await expect(createSubscriptionCheckout("tenant", "member", "plan", fake.stripe))
      .rejects.toMatchObject({ code: "PLAN_PROGRAM_MISMATCH" });
    expect(fake.create).not.toHaveBeenCalled();
  });
  it("rejects wrong merchant cancellation before subscription mutation", async () => {
    execute.mockResolvedValue({ rows: [{ ...cancellationRecord, stripe_account_id: "acct_other" }] });
    const fake = client();
    await expect(cancelSubscriptionAtPeriodEnd("tenant", "member", fake.stripe))
      .rejects.toMatchObject({ code: "TAPPASS_MERCHANT_ACCOUNT_MISMATCH" });
    expect(fake.update).not.toHaveBeenCalled();
  });
  it("rejects another tenant's cancellation before subscription mutation", async () => {
    execute.mockResolvedValue({ rows: [{ ...cancellationRecord, slug: "other-tenant" }] });
    const fake = client();
    await expect(cancelSubscriptionAtPeriodEnd("tenant", "member", fake.stripe))
      .rejects.toMatchObject({ code: "HAMMER_CLUB_TENANT_REQUIRED" });
    expect(fake.update).not.toHaveBeenCalled();
  });
  it("allows end-of-period cancellation only in the selected merchant", async () => {
    execute
      .mockResolvedValueOnce({ rows: [cancellationRecord] })
      .mockResolvedValueOnce({ rows: [] });
    const fake = client();
    await cancelSubscriptionAtPeriodEnd("tenant", "member", fake.stripe);
    expect(fake.update).toHaveBeenCalledWith("sub_Synthetic",
      { cancel_at_period_end: true }, { stripeAccount: accountId });
    expect(execute).toHaveBeenCalledTimes(2);
    const persistedUpdate = new PgDialect().sqlToQuery(execute.mock.calls[1]![0] as never);
    expect(persistedUpdate.sql).toMatch(
      /UPDATE memberships\s+SET cancel_at_period_end = true\s+WHERE id = \$1\s+AND tenant_id = \$2\s+AND member_id = \$3\s+AND external_subscription_id = \$4\s+AND payment_source = 'stripe'\s+AND status = 'active'/,
    );
    expect(persistedUpdate.params).toEqual([
      cancellationRecord.id, "tenant", "member", "sub_Synthetic",
    ]);
    expect(persistedUpdate.sql.match(/SET([\s\S]*?)WHERE/)?.[1]).toMatch(
      /^\s+cancel_at_period_end = true\s+$/,
    );
  });
  it("does not persist cancellation when Stripe rejects the request", async () => {
    execute.mockResolvedValueOnce({ rows: [cancellationRecord] });
    const fake = client();
    fake.update.mockRejectedValueOnce(new Error("Stripe unavailable"));

    await expect(cancelSubscriptionAtPeriodEnd("tenant", "member", fake.stripe))
      .rejects.toThrow("Stripe unavailable");

    expect(fake.update).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});