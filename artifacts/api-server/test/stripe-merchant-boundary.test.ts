import { LEGACY_HAMMER_MODULES } from "../src/server/tenant-module-config";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { PgDialect } from "drizzle-orm/pg-core";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@workspace/db", () => ({ db: { execute } }));
// Merchant validation unit tests mock lifecycle IO; real locking is covered by deletion integration tests.
vi.mock("../src/server/member-lifecycle", () => ({ withMemberLifecycleLock: async (_tenant: string, _member: string, work: (client: unknown) => Promise<unknown>) => work({}), assertMemberCanSubscribe: async () => {} }));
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
  const priceRetrieve = vi.fn();
  return {
    stripe: {
      accounts: { retrieve },
      checkout: { sessions: { create } },
      prices: { retrieve: priceRetrieve },
      subscriptions: { update },
    } as unknown as StripeBillingClient,
    retrieve, create, update, priceRetrieve,
  };
}
const checkoutRecord = {
  stripe_account_id: accountId, stripe_onboarding_complete: true,
  operating_mode: "club", program: "club", stripe_price_id: "price_Synthetic",
  price_cents: 1500, billing_cadence: "monthly", slug: "hammer-burger", modules: LEGACY_HAMMER_MODULES,
  plan_name: "Mug Club (Paid)",
};
const cancellationRecord = {
  id: "membership-fixture",
  membership_stripe_account_id: accountId,
  tenant_stripe_account_id: accountId,
  external_subscription_id: "sub_Synthetic", slug: "hammer-burger", modules: LEGACY_HAMMER_MODULES,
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
    execute.mockResolvedValue({ rows: [{ ...checkoutRecord, slug: "other-tenant", modules: null }] });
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
    execute.mockResolvedValue({
      rows: [{
        ...cancellationRecord,
        membership_stripe_account_id: "acct_other",
        tenant_stripe_account_id: "acct_other",
      }],
    });
    const fake = client();
    await expect(cancelSubscriptionAtPeriodEnd("tenant", "member", fake.stripe))
      .rejects.toMatchObject({ code: "TAPPASS_MERCHANT_ACCOUNT_MISMATCH" });
    expect(fake.update).not.toHaveBeenCalled();
  });
  it("rejects another tenant's cancellation before subscription mutation", async () => {
    execute.mockResolvedValue({ rows: [{ ...cancellationRecord, slug: "other-tenant", modules: null }] });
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

  it("routes live checkout and cancellation by each tenant's verified mapping", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const liveAccountId = "acct_2LivePartner93";
      const liveRecord = {
        ...checkoutRecord,
        stripe_account_id: liveAccountId,
        stripe_price_id: "price_partner_live",
        slug: "another-club-tenant", modules: null,
        plan_name: "Partner Club",
      };
      const liveStripeAccount = {
        id: liveAccountId,
        type: "standard",
        metadata: { tenantId: "tenant" },
        details_submitted: true,
        charges_enabled: true,
        payouts_enabled: true,
        controller: {
          losses: { payments: "stripe" },
          fees: { payer: "account" },
          stripe_dashboard: { type: "full" },
          requirement_collection: "stripe",
        },
      };
      execute.mockResolvedValueOnce({ rows: [liveRecord] });
      const checkout = client();
      checkout.retrieve.mockResolvedValueOnce(liveStripeAccount as never);
      checkout.priceRetrieve.mockResolvedValueOnce({
        id: "price_partner_live",
        active: true,
        livemode: true,
        currency: "usd",
        unit_amount: 1500,
        product: "prod_partner_live",
        recurring: { interval: "month", interval_count: 1 },
      } as never);
      await createSubscriptionCheckout("tenant", "member", "plan", checkout.stripe);
      expect(checkout.create).toHaveBeenCalledWith(
        expect.any(Object),
        { stripeAccount: liveAccountId },
      );

      execute
        .mockResolvedValueOnce({
          rows: [{
            ...cancellationRecord,
            membership_stripe_account_id: liveAccountId,
            tenant_stripe_account_id: liveAccountId,
            slug: "another-club-tenant", modules: null,
          }],
        })
        .mockResolvedValueOnce({ rows: [] });
      const cancellation = client();
      await cancelSubscriptionAtPeriodEnd("tenant", "member", cancellation.stripe);
      expect(cancellation.update).toHaveBeenCalledWith(
        "sub_Synthetic",
        { cancel_at_period_end: true },
        { stripeAccount: liveAccountId },
      );
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });
});