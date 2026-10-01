import Stripe from "stripe";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  getTapPassSandboxConfiguration,
  TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
  TAPPASS_SANDBOX_ACCOUNT_ID,
} from "../stripe-client";
import { stripeClient, isDirectChargeAccountCompatible } from "./stripe-billing";

const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];

const paidPlanCatalog = [
  {
    name: "Mug Club (Paid)",
    productId: "prod_VMar6oRCYxm91b",
    priceCents: 1_500,
    billingCadence: "monthly" as const,
  },
  {
    name: "Burger Club (Paid)",
    productId: "prod_VMarNhKJl1hlKV",
    priceCents: 1_500,
    billingCadence: "monthly" as const,
  },
  {
    name: "Hammer Head VIP (Paid)",
    productId: "prod_VMasW7pG3DTwGT",
    priceCents: 30_000,
    billingCadence: "annual" as const,
  },
] as const;

export class OwnerBillingError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "OwnerBillingError";
  }
}

export type TapPassBillingStatus = {
  credentialConfigured: boolean;
  webhookConfigured: boolean;
  expectedPlatformAccountId: string;
  expectedConnectedAccountId: string;
  platformAccountVerified: boolean;
  connectedAccountVerified: boolean;
  onboardingComplete: boolean;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  linkedToTenant: boolean;
};

async function requireHammerClubTenant(tenantId: string): Promise<{
  stripeAccountId: string | null;
  stripeOnboardingComplete: boolean;
}> {
  const result = await db.execute(sql`
    SELECT slug, operating_mode, stripe_account_id AS "stripeAccountId",
      stripe_onboarding_complete AS "stripeOnboardingComplete"
    FROM tenants
    WHERE id = ${tenantId}
    LIMIT 1
  `);
  const tenant = rows<{
    slug: string;
    operating_mode: "loyalty" | "club";
    stripeAccountId: string | null;
    stripeOnboardingComplete: boolean;
  }>(result)[0];
  if (!tenant || tenant.slug !== "hammer-burger") {
    throw new OwnerBillingError(
      "HAMMER_TENANT_REQUIRED",
      "TapPass test billing controls are restricted to the Hammer tenant.",
      403,
    );
  }
  if (tenant.operating_mode !== "club") {
    throw new OwnerBillingError(
      "CLUB_MODE_REQUIRED",
      "Stripe club billing is available only while this tenant is in club mode.",
      409,
    );
  }
  return {
    stripeAccountId: tenant.stripeAccountId,
    stripeOnboardingComplete: tenant.stripeOnboardingComplete,
  };
}

async function requireTapPassPlatformAccount(
  stripe: Stripe,
): Promise<void> {
  const platform = await stripe.accounts.retrieve(null);
  if (platform.id !== TAPPASS_SANDBOX_ACCOUNT_ID) {
    throw new OwnerBillingError(
      "TAPPASS_PLATFORM_ACCOUNT_MISMATCH",
      "The configured Stripe credential is not authorized for the TapPass sandbox.",
      409,
    );
  }
}

async function retrieveTapPassConnectedAccount(stripe: Stripe): Promise<Stripe.Account> {
  await requireTapPassPlatformAccount(stripe);
  const account = await stripe.accounts.retrieve(TAPPASS_CONNECTED_TEST_ACCOUNT_ID);
  if (account.id !== TAPPASS_CONNECTED_TEST_ACCOUNT_ID) {
    throw new OwnerBillingError(
      "TAPPASS_CONNECTED_ACCOUNT_MISMATCH",
      "Stripe did not return the selected TapPass test merchant account.",
      409,
    );
  }
  if (
    !isDirectChargeAccountCompatible(
      account as unknown as Parameters<typeof isDirectChargeAccountCompatible>[0],
    )
  ) {
    throw new OwnerBillingError(
      "STRIPE_ACCOUNT_INCOMPATIBLE",
      "The TapPass test merchant is not configured for direct connected-account charges.",
      409,
    );
  }
  return account;
}

function accountOnboardingComplete(account: Stripe.Account): boolean {
  return Boolean(
    account.details_submitted &&
      account.charges_enabled &&
      account.payouts_enabled,
  );
}

export async function getTapPassOwnerBillingStatus(
  tenantId: string,
): Promise<TapPassBillingStatus> {
  const tenant = await requireHammerClubTenant(tenantId);
  const configuration = getTapPassSandboxConfiguration();
  const base: TapPassBillingStatus = {
    credentialConfigured: configuration.credentialConfigured,
    webhookConfigured: configuration.webhookConfigured,
    expectedPlatformAccountId: TAPPASS_SANDBOX_ACCOUNT_ID,
    expectedConnectedAccountId: TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
    platformAccountVerified: false,
    connectedAccountVerified: false,
    onboardingComplete: tenant.stripeOnboardingComplete,
    chargesEnabled: false,
    payoutsEnabled: false,
    linkedToTenant: tenant.stripeAccountId === TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
  };
  if (!configuration.credentialConfigured) return base;

  const stripe = await stripeClient();
  const account = await retrieveTapPassConnectedAccount(stripe);
  const complete = accountOnboardingComplete(account);
  if (base.linkedToTenant && tenant.stripeOnboardingComplete !== complete) {
    await db.execute(sql`
      UPDATE tenants
      SET stripe_onboarding_complete = ${complete}, updated_at = now()
      WHERE id = ${tenantId}
        AND stripe_account_id = ${TAPPASS_CONNECTED_TEST_ACCOUNT_ID}
    `);
  }
  return {
    ...base,
    platformAccountVerified: true,
    connectedAccountVerified: true,
    onboardingComplete: complete,
    chargesEnabled: Boolean(account.charges_enabled),
    payoutsEnabled: Boolean(account.payouts_enabled),
  };
}

/**
 * A tenant owner explicitly selects the already-existing TapPass Standard
 * merchant. This operation never creates or updates a Stripe account.
 */
export async function linkTapPassTestAccountForTenant(
  tenantId: string,
  stripe: Stripe,
): Promise<{ accountId: string; onboardingComplete: boolean }> {
  const tenant = await requireHammerClubTenant(tenantId);
  if (
    tenant.stripeAccountId &&
    tenant.stripeAccountId !== TAPPASS_CONNECTED_TEST_ACCOUNT_ID
  ) {
    throw new OwnerBillingError(
      "STRIPE_ACCOUNT_ALREADY_LINKED",
      "This tenant is already linked to a different Stripe account. It was not changed.",
      409,
    );
  }
  const account = await retrieveTapPassConnectedAccount(stripe);
  const complete = accountOnboardingComplete(account);
  await db.execute(sql`
    UPDATE tenants
    SET stripe_account_id = ${TAPPASS_CONNECTED_TEST_ACCOUNT_ID},
        stripe_onboarding_complete = ${complete},
        updated_at = now()
    WHERE id = ${tenantId}
      AND operating_mode = 'club'
      AND (stripe_account_id IS NULL OR stripe_account_id = ${TAPPASS_CONNECTED_TEST_ACCOUNT_ID})
  `);
  const after = await requireHammerClubTenant(tenantId);
  if (after.stripeAccountId !== TAPPASS_CONNECTED_TEST_ACCOUNT_ID) {
    throw new OwnerBillingError(
      "STRIPE_ACCOUNT_LINK_CONFLICT",
      "The tenant could not be linked to the selected TapPass merchant account.",
      409,
    );
  }
  return { accountId: TAPPASS_CONNECTED_TEST_ACCOUNT_ID, onboardingComplete: complete };
}

function cadenceMatches(
  price: Stripe.Price,
  definition: (typeof paidPlanCatalog)[number],
): boolean {
  return definition.billingCadence === "monthly"
    ? price.recurring?.interval === "month" &&
        price.recurring.interval_count === 1
    : (price.recurring?.interval === "year" &&
        price.recurring.interval_count === 1) ||
        (price.recurring?.interval === "month" &&
          price.recurring.interval_count === 12);
}

function priceMatches(
  price: Stripe.Price,
  definition: (typeof paidPlanCatalog)[number],
): boolean {
  return Boolean(
    price.active &&
      price.livemode !== true &&
      price.recurring?.usage_type !== "metered" &&
      !price.transform_quantity &&
      price.currency.toLowerCase() === "usd" &&
      price.unit_amount === definition.priceCents &&
      cadenceMatches(price, definition),
  );
}

function priceProductId(price: Stripe.Price): string | undefined {
  if (typeof price.product === "string") return price.product;
  return price.product && typeof price.product === "object"
    ? price.product.id
    : undefined;
}

export async function listVerifiedTapPassClubPrices(
  tenantId: string,
): Promise<{
  platformAccountId: string;
  connectedAccountId: string;
  plans: Array<{
    name: string;
    planId: string | null;
    productId: string;
    amountCents: number;
    billingCadence: "monthly" | "annual";
    prices: Array<{ id: string; nickname: string | null }>;
    mappedPriceId: string | null;
  }>;
}> {
  const tenant = await requireHammerClubTenant(tenantId);
  if (tenant.stripeAccountId !== TAPPASS_CONNECTED_TEST_ACCOUNT_ID) {
    throw new OwnerBillingError(
      "TAPPASS_ACCOUNT_NOT_LINKED",
      "Verify and link the TapPass test merchant before mapping its prices.",
      409,
    );
  }
  const stripe = await stripeClient();
  await retrieveTapPassConnectedAccount(stripe);

  const planRowsResult = await db.execute(sql`
    SELECT id, name, stripe_price_id AS "stripePriceId"
    FROM plans
    WHERE tenant_id = ${tenantId} AND program = 'club' AND active = true
  `);
  const plans = rows<{ id: string; name: string; stripePriceId: string | null }>(
    planRowsResult,
  );

  const result = [];
  for (const definition of paidPlanCatalog) {
    const product = await stripe.products.retrieve(
      definition.productId,
      {},
      { stripeAccount: TAPPASS_CONNECTED_TEST_ACCOUNT_ID },
    );
    if (product.id !== definition.productId || !product.active) {
      throw new OwnerBillingError(
        "STRIPE_PRODUCT_NOT_AVAILABLE",
        `The existing ${definition.name} Stripe product is unavailable in the selected test merchant.`,
        409,
      );
    }
    const listed = await stripe.prices.list(
      { product: definition.productId, active: true, limit: 100 },
      { stripeAccount: TAPPASS_CONNECTED_TEST_ACCOUNT_ID },
    );
    const verifiedPrices = listed.data.filter(
      (price) =>
        priceProductId(price) === definition.productId &&
        priceMatches(price, definition),
    );
    const plan = plans.find((candidate) => candidate.name === definition.name);
    result.push({
      name: definition.name,
      planId: plan?.id ?? null,
      productId: definition.productId,
      amountCents: definition.priceCents,
      billingCadence: definition.billingCadence,
      prices: verifiedPrices.map((price) => ({
        id: price.id,
        nickname: price.nickname,
      })),
      mappedPriceId: plan?.stripePriceId ?? null,
    });
  }
  return {
    platformAccountId: TAPPASS_SANDBOX_ACCOUNT_ID,
    connectedAccountId: TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
    plans: result,
  };
}

export async function mapVerifiedTapPassPrice(input: {
  tenantId: string;
  planId: string;
  priceId: string;
}): Promise<{ planId: string; name: string; stripePriceId: string }> {
  const tenant = await requireHammerClubTenant(input.tenantId);
  if (tenant.stripeAccountId !== TAPPASS_CONNECTED_TEST_ACCOUNT_ID) {
    throw new OwnerBillingError(
      "TAPPASS_ACCOUNT_NOT_LINKED",
      "Verify and link the TapPass test merchant before mapping its prices.",
      409,
    );
  }
  if (!/^price_[A-Za-z0-9]+$/.test(input.priceId)) {
    throw new OwnerBillingError(
      "INVALID_PRICE_ID",
      "A valid existing Stripe Price ID is required.",
      400,
    );
  }

  const planResult = await db.execute(sql`
    SELECT id, name, price_cents AS "priceCents",
      billing_cadence AS "billingCadence"
    FROM plans
    WHERE id = ${input.planId}
      AND tenant_id = ${input.tenantId}
      AND program = 'club'
      AND active = true
    LIMIT 1
  `);
  const plan = rows<{
    id: string;
    name: string;
    priceCents: number;
    billingCadence: "monthly" | "annual";
  }>(planResult)[0];
  if (!plan) {
    throw new OwnerBillingError(
      "CLUB_PLAN_NOT_FOUND",
      "The selected paid club plan was not found for this tenant.",
      404,
    );
  }
  const definition = paidPlanCatalog.find((entry) => entry.name === plan.name);
  if (
    !definition ||
    plan.priceCents !== definition.priceCents ||
    plan.billingCadence !== definition.billingCadence
  ) {
    throw new OwnerBillingError(
      "CLUB_PLAN_NOT_SUPPORTED",
      "Only the three approved paid Hammer plans can be mapped to these existing prices.",
      409,
    );
  }

  const stripe = await stripeClient();
  await retrieveTapPassConnectedAccount(stripe);
  let price: Stripe.Price;
  try {
    price = await stripe.prices.retrieve(
      input.priceId,
      {},
      { stripeAccount: TAPPASS_CONNECTED_TEST_ACCOUNT_ID },
    );
  } catch {
    throw new OwnerBillingError(
      "STRIPE_PRICE_NOT_FOUND",
      "That price does not exist in the selected TapPass test merchant.",
      404,
    );
  }
  if (
    priceProductId(price) !== definition.productId ||
    !priceMatches(price, definition)
  ) {
    throw new OwnerBillingError(
      "STRIPE_PRICE_MISMATCH",
      "The existing price must be active, recurring in USD, match the expected amount and cadence, and belong to the approved product.",
      409,
    );
  }

  const product = await stripe.products.retrieve(
    definition.productId, {}, { stripeAccount: TAPPASS_CONNECTED_TEST_ACCOUNT_ID },
  );
  if (product.id !== definition.productId || !product.active || product.livemode === true) {
    throw new OwnerBillingError("STRIPE_PRODUCT_NOT_AVAILABLE",
      "The approved existing test product must be active before its price can be mapped.", 409);
  }
  const updated = await db.execute(sql`
    UPDATE plans
    SET stripe_price_id = ${price.id}
    WHERE id = ${plan.id}
      AND tenant_id = ${input.tenantId}
      AND program = 'club'
      AND active = true
      AND name = ${definition.name}
      AND price_cents = ${definition.priceCents}
      AND billing_cadence = ${definition.billingCadence}
    RETURNING id
  `);
  if (!updated.rows.length) {
    throw new OwnerBillingError("CLUB_PLAN_CHANGED", "The plan changed while its price was being verified. Refresh and try again.", 409);
  }
  return { planId: plan.id, name: plan.name, stripePriceId: price.id };
}
