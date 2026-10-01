import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  stripeClient: vi.fn(),
  config: vi.fn(),
}));

vi.mock("@workspace/db", () => ({ db: { execute: mocks.execute } }));
vi.mock("../src/server/services/stripe-billing", () => ({
  stripeClient: mocks.stripeClient,
  isDirectChargeAccountCompatible: (account: any) =>
    account.deleted !== true &&
    account.type === "standard" &&
    account.controller?.losses?.payments === "stripe" &&
    account.controller?.fees?.payer === "account" &&
    account.controller?.stripe_dashboard?.type === "full" &&
    account.controller?.requirement_collection === "stripe",
}));
vi.mock("../src/server/stripe-client", () => ({
  TAPPASS_SANDBOX_ACCOUNT_ID: "acct_1UJmbgGR7kIBjgjs",
  TAPPASS_CONNECTED_TEST_ACCOUNT_ID: "acct_1UJmcvGR7keIHPVL",
  getTapPassSandboxConfiguration: mocks.config,
}));

import {
  OwnerBillingError,
  linkTapPassTestAccountForTenant,
  listVerifiedTapPassClubPrices,
  mapVerifiedTapPassPrice,
} from "../src/server/services/owner-stripe-billing";

const tenant = {
  slug: "hammer-burger",
  operating_mode: "club",
  stripeAccountId: "acct_1UJmcvGR7keIHPVL",
  stripeOnboardingComplete: false,
};
const connectedAccount = {
  id: "acct_1UJmcvGR7keIHPVL",
  type: "standard",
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

function fakeStripe() {
  const accountRetrieve = vi.fn(async (id?: string) =>
    id ? connectedAccount : { id: "acct_1UJmbgGR7kIBjgjs" },
  );
  const priceRetrieve = vi.fn(async () => ({
    id: "price_MugExisting",
    active: true,
    currency: "usd",
    unit_amount: 1500,
    recurring: { interval: "month", interval_count: 1 },
    product: "prod_VMar6oRCYxm91b",
  }));
  const stripe = {
    accounts: { retrieve: accountRetrieve },
    prices: { retrieve: priceRetrieve },
    products: {
      retrieve: vi.fn(async (id: string) => ({ id, active: true })),
    },
  };
  mocks.stripeClient.mockResolvedValue(stripe);
  return { stripe, accountRetrieve, priceRetrieve };
}

describe("owner TapPass test billing service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.config.mockReturnValue({
      credentialConfigured: true,
      webhookConfigured: true,
      expectedPlatformAccountId: "acct_1UJmbgGR7kIBjgjs",
      expectedConnectedAccountId: "acct_1UJmcvGR7keIHPVL",
    });
  });

  it("does not link a different tenant's existing Stripe account or create a replacement", async () => {
    mocks.execute.mockResolvedValueOnce({
      rows: [{ ...tenant, stripeAccountId: "acct_old_unrelated" }],
    });
    const { stripe, accountRetrieve } = fakeStripe();
    await expect(
      linkTapPassTestAccountForTenant("hammer-tenant", stripe as never),
    ).rejects.toMatchObject({ code: "STRIPE_ACCOUNT_ALREADY_LINKED" });
    expect(accountRetrieve).not.toHaveBeenCalled();
    expect((stripe.accounts as any).create).toBeUndefined();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });

  it("links only the preverified TapPass merchant after explicit tenant-owner action", async () => {
    mocks.execute
      .mockResolvedValueOnce({
        rows: [{ ...tenant, stripeAccountId: null }],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [tenant] });
    const { stripe, accountRetrieve } = fakeStripe();
    const linked = await linkTapPassTestAccountForTenant(
      "hammer-tenant",
      stripe as never,
    );
    expect(linked).toEqual({
      accountId: "acct_1UJmcvGR7keIHPVL",
      onboardingComplete: true,
    });
    expect(mocks.execute).toHaveBeenCalledTimes(3);
    expect(accountRetrieve).toHaveBeenCalledTimes(2);
    expect((stripe.accounts as any).create).toBeUndefined();
  });

  it("stops before reading products when the credential belongs to another platform account", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [tenant] });
    const { stripe, accountRetrieve } = fakeStripe();
    accountRetrieve.mockResolvedValueOnce({ id: "acct_1ULrphCV1oKh355W" } as never);
    await expect(
      listVerifiedTapPassClubPrices("hammer-tenant"),
    ).rejects.toMatchObject({ code: "TAPPASS_PLATFORM_ACCOUNT_MISMATCH" });
    const productRetrieve = stripe.products.retrieve as ReturnType<typeof vi.fn>;
    expect(productRetrieve).not.toHaveBeenCalled();
  });

  it("rejects a price from the wrong product before writing its mapping", async () => {
    mocks.execute
      .mockResolvedValueOnce({ rows: [tenant] })
      .mockResolvedValueOnce({
        rows: [{
          id: "paid-mug-plan",
          name: "Mug Club (Paid)",
          priceCents: 1500,
          billingCadence: "monthly",
        }],
      });
    const { stripe: _stripe, priceRetrieve } = fakeStripe();
    priceRetrieve.mockResolvedValueOnce({
      id: "price_MugExisting",
      active: true,
      currency: "usd",
      unit_amount: 1500,
      recurring: { interval: "month", interval_count: 1 },
      product: "prod_not_the_approved_product",
    } as never);
    await expect(
      mapVerifiedTapPassPrice({
        tenantId: "hammer-tenant",
        planId: "paid-mug-plan",
        priceId: "price_MugExisting",
      }),
    ).rejects.toMatchObject({ code: "STRIPE_PRICE_MISMATCH" });
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });

  it("rejects a right-product price with a wrong amount, currency, or recurring cadence", async () => {
    mocks.execute
      .mockResolvedValueOnce({ rows: [tenant] })
      .mockResolvedValueOnce({
        rows: [{
          id: "paid-mug-plan",
          name: "Mug Club (Paid)",
          priceCents: 1500,
          billingCadence: "monthly",
        }],
      });
    const { priceRetrieve } = fakeStripe();
    priceRetrieve.mockResolvedValueOnce({
      id: "price_MugExisting",
      active: true,
      currency: "cad",
      unit_amount: 1600,
      recurring: { interval: "year", interval_count: 1 },
      product: "prod_VMar6oRCYxm91b",
    } as never);
    await expect(
      mapVerifiedTapPassPrice({
        tenantId: "hammer-tenant",
        planId: "paid-mug-plan",
        priceId: "price_MugExisting",
      }),
    ).rejects.toMatchObject({ code: "STRIPE_PRICE_MISMATCH" });
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });

  it("maps an existing exact USD recurring price only after account, product, amount, and cadence checks", async () => {
    mocks.execute
      .mockResolvedValueOnce({ rows: [tenant] })
      .mockResolvedValueOnce({
        rows: [{
          id: "paid-mug-plan",
          name: "Mug Club (Paid)",
          priceCents: 1500,
          billingCadence: "monthly",
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: "paid-mug-plan" }] });
    const { stripe, accountRetrieve } = fakeStripe();
    const mapped = await mapVerifiedTapPassPrice({
      tenantId: "hammer-tenant",
      planId: "paid-mug-plan",
      priceId: "price_MugExisting",
    });
    expect(mapped).toEqual({
      planId: "paid-mug-plan",
      name: "Mug Club (Paid)",
      stripePriceId: "price_MugExisting",
    });
    expect(accountRetrieve).toHaveBeenNthCalledWith(1, null);
    expect(accountRetrieve).toHaveBeenNthCalledWith(
      2,
      "acct_1UJmcvGR7keIHPVL",
    );
    expect(stripe.prices.retrieve).toHaveBeenCalledWith(
      "price_MugExisting",
      {},
      { stripeAccount: "acct_1UJmcvGR7keIHPVL" },
    );
    expect(mocks.execute).toHaveBeenCalledTimes(3);
  });

  it("rejects foreign tenant and non-club tenant fixtures before contacting Stripe", async () => {
    mocks.execute
      .mockResolvedValueOnce({
        rows: [{ ...tenant, slug: "other-club" }],
      })
      .mockResolvedValueOnce({
        rows: [{ ...tenant, operating_mode: "loyalty" }],
      });
    const { accountRetrieve } = fakeStripe();
    await expect(
      listVerifiedTapPassClubPrices("tenant"),
    ).rejects.toBeInstanceOf(OwnerBillingError);
    await expect(
      linkTapPassTestAccountForTenant("tenant", {} as never),
    ).rejects.toMatchObject({ code: "CLUB_MODE_REQUIRED" });
    expect(accountRetrieve).not.toHaveBeenCalled();
  });
});
