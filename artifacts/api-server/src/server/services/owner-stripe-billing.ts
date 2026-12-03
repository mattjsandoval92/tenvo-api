import { activeClub, parseModules } from "../tenant-modules";
import Stripe from "stripe";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  getTapPassBillingConfiguration,
} from "../stripe-client";
import { stripeClient, isDirectChargeAccountCompatible } from "./stripe-billing";
import {
  findHammerPlan,
  hammerPlansForMode,
  type HammerBillingPlan,
} from "../hammer-billing-catalog";

const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];
const paidPlanCatalog = (): readonly HammerBillingPlan[] =>
  hammerPlansForMode(getTapPassBillingConfiguration().mode);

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
  mode: "live" | "sandbox";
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
    SELECT features->'modules' AS modules, operating_mode, stripe_account_id AS "stripeAccountId",
      stripe_onboarding_complete AS "stripeOnboardingComplete"
    FROM tenants
    WHERE id = ${tenantId}
    LIMIT 1
  `);
  const tenant = rows<{
    modules: unknown;
    operating_mode: "loyalty" | "club";
    stripeAccountId: string | null;
    stripeOnboardingComplete: boolean;
  }>(result)[0];
  if (!tenant || !activeClub(parseModules(tenant.modules)).enabled) {
    throw new OwnerBillingError(
      "CLUB_MODULE_REQUIRED",
      "Club billing needs the Club memberships module. Ask Tenvo to switch it on for this business.",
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
  const configuration = getTapPassBillingConfiguration();
  const platform = await stripe.accounts.retrieve(null);
  if (platform.id !== configuration.expectedPlatformAccountId) {
    throw new OwnerBillingError(
      "TAPPASS_PLATFORM_ACCOUNT_MISMATCH",
      `The configured Stripe credential is not authorized for the TapPass ${configuration.mode} account.`,
      409,
    );
  }
}

async function retrieveTapPassConnectedAccount(stripe: Stripe): Promise<Stripe.Account> {
  await requireTapPassPlatformAccount(stripe);
  const expectedAccountId = getTapPassBillingConfiguration().expectedConnectedAccountId;
  const account = await stripe.accounts.retrieve(expectedAccountId);
  if (account.id !== expectedAccountId) {
    throw new OwnerBillingError(
      "TAPPASS_CONNECTED_ACCOUNT_MISMATCH",
      "Stripe did not return the selected TapPass merchant account.",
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
      `The TapPass ${getTapPassBillingConfiguration().mode} merchant is not configured for direct connected-account charges.`,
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
  const configuration = getTapPassBillingConfiguration();
  const base: TapPassBillingStatus = {
    mode: configuration.mode,
    credentialConfigured: configuration.credentialConfigured,
    webhookConfigured: configuration.webhookConfigured,
    expectedPlatformAccountId: configuration.expectedPlatformAccountId,
    expectedConnectedAccountId: configuration.expectedConnectedAccountId,
    platformAccountVerified: false,
    connectedAccountVerified: false,
    onboardingComplete: tenant.stripeOnboardingComplete,
    chargesEnabled: false,
    payoutsEnabled: false,
    linkedToTenant: tenant.stripeAccountId === configuration.expectedConnectedAccountId,
  };
  if (!configuration.credentialConfigured) return base;

  const stripe = await stripeClient();
  const account = await retrieveTapPassConnectedAccount(stripe);
  const complete = accountOnboardingComplete(account);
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
export async function linkTapPassMerchantAccountForTenant(
  tenantId: string,
  stripe: Stripe,
): Promise<{ accountId: string; onboardingComplete: boolean }> {
  const tenant = await requireHammerClubTenant(tenantId);
  const expectedAccountId = getTapPassBillingConfiguration().expectedConnectedAccountId;
  if (
    tenant.stripeAccountId &&
    tenant.stripeAccountId !== expectedAccountId
  ) {
    throw new OwnerBillingError(
      "STRIPE_ACCOUNT_ALREADY_LINKED",
      "This tenant is already linked to a different Stripe account. It was not changed.",
      409,
    );
  }
  const account = await retrieveTapPassConnectedAccount(stripe);
  const complete = accountOnboardingComplete(account);
  const configuration = getTapPassBillingConfiguration();
  if (configuration.mode === "live") {
    if (!complete) {
      throw new OwnerBillingError(
        "LIVE_MERCHANT_NOT_READY",
        "The existing live merchant is not fully enabled. Its tenant mapping was not changed.",
        409,
      );
    }
    await verifyLiveTapPassCatalog(stripe);
  }
  await db.execute(sql`
    UPDATE tenants
    SET stripe_account_id = ${expectedAccountId},
        stripe_onboarding_complete = ${complete},
        updated_at = now()
    WHERE id = ${tenantId}
      AND operating_mode = 'club'
      AND (stripe_account_id IS NULL OR stripe_account_id = ${expectedAccountId})
  `);
  const after = await requireHammerClubTenant(tenantId);
  if (after.stripeAccountId !== expectedAccountId) {
    throw new OwnerBillingError(
      "STRIPE_ACCOUNT_LINK_CONFLICT",
      "The tenant could not be linked to the selected TapPass merchant account.",
      409,
    );
  }
  return { accountId: expectedAccountId, onboardingComplete: complete };
}

function cadenceMatches(
  price: Stripe.Price,
  definition: HammerBillingPlan,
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
  definition: HammerBillingPlan,
): boolean {
  const live = getTapPassBillingConfiguration().mode === "live";
  return Boolean(
    price.active &&
      price.livemode === live &&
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

async function verifyLiveTapPassCatalog(stripe: Stripe): Promise<void> {
  const configuration = getTapPassBillingConfiguration();
  for (const definition of paidPlanCatalog()) {
    let product: Stripe.Product;
    try {
      product = await stripe.products.retrieve(
        definition.productId,
        {},
        { stripeAccount: configuration.expectedConnectedAccountId },
      );
    } catch {
      throw new OwnerBillingError(
        "LIVE_PRODUCT_NOT_VERIFIED",
        "The supplied live TapPass products could not all be verified. No billing mapping was changed.",
        409,
      );
    }
    if (
      product.id !== definition.productId ||
      !product.active ||
      product.livemode !== true
    ) {
      throw new OwnerBillingError(
        "LIVE_PRODUCT_NOT_VERIFIED",
        "A supplied live TapPass product did not match the selected merchant. No billing mapping was changed.",
        409,
      );
    }

    let price: Stripe.Price;
    try {
      price = await stripe.prices.retrieve(
        definition.priceId,
        {},
        { stripeAccount: configuration.expectedConnectedAccountId },
      );
    } catch {
      throw new OwnerBillingError(
        "LIVE_PRICE_NOT_VERIFIED",
        "The supplied live TapPass prices could not all be verified. No billing mapping was changed.",
        409,
      );
    }
    if (
      price.id !== definition.priceId ||
      priceProductId(price) !== definition.productId ||
      !priceMatches(price, definition)
    ) {
      throw new OwnerBillingError(
        "LIVE_PRICE_NOT_VERIFIED",
        "A supplied live TapPass price did not match its approved product and plan. No billing mapping was changed.",
        409,
      );
    }
  }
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
  const configuration = getTapPassBillingConfiguration();
  if (tenant.stripeAccountId !== configuration.expectedConnectedAccountId) {
    throw new OwnerBillingError(
      "TAPPASS_ACCOUNT_NOT_LINKED",
      `Verify and link the TapPass ${configuration.mode} merchant before mapping its prices.`,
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
  for (const definition of paidPlanCatalog()) {
    const product = await stripe.products.retrieve(
      definition.productId,
      {},
      { stripeAccount: configuration.expectedConnectedAccountId },
    );
    if (
      product.id !== definition.productId ||
      !product.active ||
      product.livemode !== (configuration.mode === "live")
    ) {
      throw new OwnerBillingError(
        "STRIPE_PRODUCT_NOT_AVAILABLE",
        `The existing ${definition.planName} Stripe product is unavailable in the selected ${configuration.mode} merchant.`,
        409,
      );
    }
    const candidatePrices = configuration.mode === "live"
      ? [await stripe.prices.retrieve(
          definition.priceId,
          {},
          { stripeAccount: configuration.expectedConnectedAccountId },
        )]
      : (await stripe.prices.list(
          { product: definition.productId, active: true, limit: 100 },
          { stripeAccount: configuration.expectedConnectedAccountId },
        )).data;
    const verifiedPrices = candidatePrices.filter(
      (price) => (configuration.mode !== "live" || price.id === definition.priceId) &&
        priceProductId(price) === definition.productId &&
        priceMatches(price, definition),
    );
    const plan = plans.find((candidate) =>
      findHammerPlan(candidate.name, configuration.mode)?.planName === definition.planName,
    );
    if (configuration.mode === "live" && verifiedPrices.length !== 1) {
      throw new OwnerBillingError(
        "LIVE_PRICE_NOT_VERIFIED",
        `The supplied live price for ${definition.planName} did not match the selected merchant and approved plan.`,
        409,
      );
    }
    result.push({
      name: definition.planName,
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
    platformAccountId: configuration.expectedPlatformAccountId,
    connectedAccountId: configuration.expectedConnectedAccountId,
    plans: result,
  };
}

export async function mapVerifiedTapPassPrice(input: {
  tenantId: string;
  planId: string;
  priceId: string;
}): Promise<{ planId: string; name: string; stripePriceId: string }> {
  const tenant = await requireHammerClubTenant(input.tenantId);
  const configuration = getTapPassBillingConfiguration();
  if (tenant.stripeAccountId !== configuration.expectedConnectedAccountId) {
    throw new OwnerBillingError(
      "TAPPASS_ACCOUNT_NOT_LINKED",
      `Verify and link the TapPass ${configuration.mode} merchant before mapping its prices.`,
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
      billing_cadence AS "billingCadence",
      stripe_price_id AS "stripePriceId"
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
    stripePriceId: string | null;
  }>(planResult)[0];
  if (!plan) {
    throw new OwnerBillingError(
      "CLUB_PLAN_NOT_FOUND",
      "The selected paid club plan was not found for this tenant.",
      404,
    );
  }
  const definition = findHammerPlan(plan.name, configuration.mode);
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
  if (plan.stripePriceId) {
    if (plan.stripePriceId === input.priceId) {
      return { planId: plan.id, name: plan.name, stripePriceId: plan.stripePriceId };
    }
    throw new OwnerBillingError(
      "CLUB_PRICE_ALREADY_MAPPED",
      "This plan already has a different stored Stripe price. The mapping was not changed.",
      409,
    );
  }
  if (configuration.mode === "live" && input.priceId !== definition.priceId) {
    throw new OwnerBillingError(
      "LIVE_PRICE_NOT_APPROVED",
      "Only the supplied verified live price for this plan can be mapped.",
      409,
    );
  }

  const stripe = await stripeClient();
  await retrieveTapPassConnectedAccount(stripe);
  if (configuration.mode === "live") {
    await verifyLiveTapPassCatalog(stripe);
  }
  let price: Stripe.Price;
  try {
    price = await stripe.prices.retrieve(
      input.priceId,
      {},
      { stripeAccount: configuration.expectedConnectedAccountId },
    );
  } catch {
    throw new OwnerBillingError(
      "STRIPE_PRICE_NOT_FOUND",
      `That price does not exist in the selected TapPass ${configuration.mode} merchant.`,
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
    definition.productId, {}, { stripeAccount: configuration.expectedConnectedAccountId },
  );
  if (
    product.id !== definition.productId ||
    !product.active ||
    product.livemode !== (configuration.mode === "live")
  ) {
    throw new OwnerBillingError("STRIPE_PRODUCT_NOT_AVAILABLE",
      `The approved existing ${configuration.mode} product must be active before its price can be mapped.`, 409);
  }
  const updated = await db.execute(sql`
    UPDATE plans
    SET stripe_price_id = ${price.id}
    WHERE id = ${plan.id}
      AND tenant_id = ${input.tenantId}
      AND program = 'club'
      AND active = true
      AND name = ${plan.name}
      AND price_cents = ${definition.priceCents}
      AND billing_cadence = ${definition.billingCadence}
      AND stripe_price_id IS NULL
    RETURNING id
  `);
  if (!updated.rows.length) {
    throw new OwnerBillingError("CLUB_PLAN_CHANGED", "The plan changed or already has a price mapping. Refresh and try again.", 409);
  }
  return { planId: plan.id, name: plan.name, stripePriceId: price.id };
}
