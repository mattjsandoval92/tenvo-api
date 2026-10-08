import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import {
  buildDirectChargeCheckoutParams,
  createDirectChargeCheckoutSession,
  createStandardConnectAccount,
  invoiceLinePriceId,
  invoiceSubscriptionId,
  isDirectChargeAccountCompatible,
  BillingRequestError,
  paidInvoicePeriod,
  processStripeEvent,
  assertSelectedTapPassMerchantAccount,
  UnknownStripeConnectedAccountError,
  type StripeBillingClient,
} from "../src/server/services/stripe-billing";

const mocks = vi.hoisted(() => ({
  txExecute: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(),
    transaction: mocks.transaction,
  },
}));

const compatibleAccount = {
  id: "acct_test_club",
  type: "standard",
  metadata: { tenantId: "tenant-1" },
  controller: {
    losses: { payments: "stripe" },
    fees: { payer: "account" },
    stripe_dashboard: { type: "full" },
    requirement_collection: "stripe",
  },
} as unknown as Stripe.Account;

function fakeStripe(): {
  client: StripeBillingClient;
  createAccount: ReturnType<typeof vi.fn>;
  createSession: ReturnType<typeof vi.fn>;
} {
  const createAccount = vi.fn(async () => compatibleAccount);
  const createSession = vi.fn(async () => ({
    id: "cs_test_direct",
    object: "checkout.session",
    url: "https://checkout.stripe.test/session",
  }));
  const client = {
    accounts: { create: createAccount, retrieve: vi.fn() },
    accountLinks: { create: vi.fn() },
    checkout: { sessions: { create: createSession } },
    prices: { retrieve: vi.fn() },
    subscriptions: { retrieve: vi.fn(), update: vi.fn() },
  } as unknown as StripeBillingClient;
  return { client, createAccount, createSession };
}

describe("Stripe Connect direct-charge billing", () => {
  it("rejects other merchant accounts before a checkout operation", async () => {
    const { client, createSession } = fakeStripe();
    expect(() => assertSelectedTapPassMerchantAccount("acct_other")).toThrow("selected TapPass");
    await expect(createDirectChargeCheckoutSession(client, {
      tenantId: "tenant-1", memberId: "member-1", planId: "plan-1",
      stripePriceId: "price_test", stripeAccountId: "acct_other",
    })).rejects.toMatchObject({ code: "TAPPASS_MERCHANT_ACCOUNT_MISMATCH" });
    expect(createSession).not.toHaveBeenCalled();
  });
  it("creates only a Standard Connect account and validates Stripe's controller settings", async () => {
    const { client, createAccount } = fakeStripe();
    const account = await createStandardConnectAccount("tenant-1", client);

    expect(account.id).toBe("acct_test_club");
    expect(createAccount).toHaveBeenCalledWith({
      type: "standard",
      metadata: { tenantId: "tenant-1" },
    });
    expect(isDirectChargeAccountCompatible(compatibleAccount)).toBe(true);
    expect(
      isDirectChargeAccountCompatible({
        ...compatibleAccount,
        controller: {
          ...compatibleAccount.controller,
          fees: { payer: "application" },
        },
      }),
    ).toBe(false);
  });

  it("routes a real Stripe price to the connected account without platform fees or transfers", async () => {
    const { client, createSession } = fakeStripe();
    const params = buildDirectChargeCheckoutParams({
      tenantId: "tenant-1",
      memberId: "member-1",
      planId: "plan-1",
      stripePriceId: "price_test_from_connected_account",
    });
    const session = await createDirectChargeCheckoutSession(client, {
      tenantId: "tenant-1",
      memberId: "member-1",
      planId: "plan-1",
      stripePriceId: "price_test_from_connected_account",
      stripeAccountId: "acct_1UJmcvGR7keIHPVL",
    });

    expect(session.id).toBe("cs_test_direct");
    expect(createSession).toHaveBeenCalledWith(params, {
      stripeAccount: "acct_1UJmcvGR7keIHPVL",
    });
    expect(params.mode).toBe("subscription");
    expect(params.line_items).toEqual([
      { price: "price_test_from_connected_account", quantity: 1 },
    ]);
    expect(params.metadata).toEqual({
      tenantId: "tenant-1",
      memberId: "member-1",
      planId: "plan-1",
    });
    expect(params.subscription_data?.metadata).toEqual(params.metadata);
    expect(params.success_url).toContain("/admin?member=1&checkout=return");
    expect(params.cancel_url).toContain("/admin?member=1&checkout=cancelled");
    expect(params).not.toHaveProperty("application_fee_amount");
    expect(params).not.toHaveProperty("transfer_data");
    expect(params.subscription_data).not.toHaveProperty("application_fee_percent");
  });

  it("adds signed browser return state only when explicitly supplied", () => {
    const returnState = "opaque.signed-checkout-state";
    const browserParams = buildDirectChargeCheckoutParams({
      tenantId: "tenant-1",
      memberId: "member-1",
      planId: "plan-1",
      stripePriceId: "price_test_from_connected_account",
      returnState,
    });
    const success = new URL(browserParams.success_url!);
    const cancel = new URL(browserParams.cancel_url!);
    expect(success.pathname).toBe("/admin");
    expect(success.searchParams.get("return_state")).toBe(returnState);
    expect(success.searchParams.get("checkout")).toBe("return");
    expect(cancel.searchParams.get("return_state")).toBe(returnState);
    expect(cancel.searchParams.get("checkout")).toBe("cancelled");

    const apiParams = buildDirectChargeCheckoutParams({
      tenantId: "tenant-1",
      memberId: "member-1",
      planId: "plan-1",
      stripePriceId: "price_test_from_connected_account",
    });
    expect(new URL(apiParams.success_url!).searchParams.has("return_state")).toBe(false);
    expect(new URL(apiParams.cancel_url!).searchParams.has("return_state")).toBe(false);
  });

  it("requires an explicit test-mode opt-in for Connect and checkout in development", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalTestMode = process.env.STRIPE_BILLING_TEST_MODE;
    process.env.NODE_ENV = "development";
    delete process.env.STRIPE_BILLING_TEST_MODE;
    const { client, createAccount, createSession } = fakeStripe();
    try {
      await expect(createStandardConnectAccount("tenant-1", client)).rejects.toMatchObject({
        code: "STRIPE_TEST_MODE_REQUIRED",
      } satisfies Partial<BillingRequestError>);
      await expect(
        createDirectChargeCheckoutSession(client, {
          tenantId: "tenant-1",
          memberId: "member-1",
          planId: "plan-1",
          stripePriceId: "price_test",
          stripeAccountId: "acct_1UJmcvGR7keIHPVL",
        }),
      ).rejects.toMatchObject({ code: "STRIPE_TEST_MODE_REQUIRED" });
      expect(createAccount).not.toHaveBeenCalled();
      expect(createSession).not.toHaveBeenCalled();

      process.env.STRIPE_BILLING_TEST_MODE = "true";
      await createStandardConnectAccount("tenant-1", client);
      await createDirectChargeCheckoutSession(client, {
        tenantId: "tenant-1",
        memberId: "member-1",
        planId: "plan-1",
        stripePriceId: "price_test",
        stripeAccountId: "acct_1UJmcvGR7keIHPVL",
      });
      expect(createAccount).toHaveBeenCalledTimes(1);
      expect(createSession).toHaveBeenCalledTimes(1);

      await expect(
        processStripeEvent(
          {
            id: "evt_live_in_development",
            object: "event",
            account: "acct_test_club",
            created: 1,
            livemode: true,
            type: "checkout.session.completed",
            data: { object: {} },
          } as unknown as Stripe.Event,
          client,
        ),
      ).rejects.toThrow(/event mode does not match TapPass sandbox billing/);
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
      if (originalTestMode === undefined) delete process.env.STRIPE_BILLING_TEST_MODE;
      else process.env.STRIPE_BILLING_TEST_MODE = originalTestMode;
    }
  });

  it("parses Stripe connected-account snapshots from API version 2026-08-26.dahlia", () => {
    const invoiceSnapshot = {
      id: "in_snapshot",
      object: "invoice",
      parent: {
        type: "subscription_details",
        subscription_details: { subscription: { id: "sub_snapshot" } },
      },
      lines: {
        data: [{
          pricing: {
            type: "price_details",
            price_details: { price: { id: "price_snapshot" } },
          },
          period: { start: 1_800_000_000, end: 1_802_592_000 },
        }],
      },
    } as unknown as Stripe.Invoice;

    const subscriptionId = invoiceSubscriptionId(invoiceSnapshot);
    expect(subscriptionId).toBe("sub_snapshot");
    expect(invoiceLinePriceId(invoiceSnapshot.lines.data[0]!)).toBe("price_snapshot");
    expect(paidInvoicePeriod(invoiceSnapshot, "price_snapshot")).toEqual({
      start: new Date(1_800_000_000 * 1000),
      end: new Date(1_802_592_000 * 1000),
    });
  });

  it("accepts mapped live connected accounts for multiple tenants and rejects unmapped ones", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => unknown) =>
      (callback as (tx: unknown) => unknown)({ execute: mocks.txExecute }),
    );
    const event = {
      id: "evt_live_other_tenant",
      object: "event",
      account: "acct_live_other_tenant",
      api_version: "2026-08-26.dahlia",
      created: 1_800_000_000,
      data: { object: {} },
      livemode: true,
      pending_webhooks: 1,
      request: null,
      type: "customer.updated",
    } as unknown as Stripe.Event;

    try {
      mocks.txExecute
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: "tenant-other" }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      const { client } = fakeStripe();
      await expect(processStripeEvent(event, client)).resolves.toBe("processed");
      expect(mocks.txExecute).toHaveBeenCalledTimes(4);

      mocks.txExecute.mockReset();
      mocks.txExecute
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      await expect(processStripeEvent({
        ...event,
        id: "evt_live_unknown_account",
        account: "acct_live_unmapped",
      } as Stripe.Event, client)).rejects.toBeInstanceOf(UnknownStripeConnectedAccountError);
      expect(mocks.txExecute).toHaveBeenCalledTimes(2);
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });
});