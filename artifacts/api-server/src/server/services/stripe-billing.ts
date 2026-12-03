import { activeClub, HAMMER_PRESET, parseModules } from "../tenant-modules";
import { withMemberLifecycleLock, assertMemberCanSubscribe as assertLifecycleCanSubscribe } from "../member-lifecycle";
import { isAllowedNativeReturn } from "../native-checkout-return";
import Stripe from "stripe";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { absoluteUrl } from "../../config/base-urls";
import { issueEntitlement } from "./entitlements";
import {
  getStripeClient,
  getTapPassBillingConfiguration,
} from "../stripe-client";
import { findHammerPlan } from "../hammer-billing-catalog";

type Executor = Pick<typeof db, "execute">;
export type StripeBillingClient = Pick<
  Stripe,
  "accounts" | "accountLinks" | "checkout" | "prices" | "subscriptions"
>;
type Metadata = Record<string, string>;
type MembershipIdentity = {
  tenant_id: string;
  tenant_slug: string;
  tenant_modules: unknown;
  member_id: string;
  plan_id: string;
  plan_name: string;
  operating_mode: "loyalty" | "club";
  program: "loyalty" | "club";
  price_cents: number;
  billing_cadence: "monthly" | "annual";
  stripe_price_id: string | null;
};

type ConnectedAccountProperties = {
  id?: string;
  type?: string;
  deleted?: boolean | void;
  details_submitted?: boolean;
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
  metadata?: Record<string, string>;
  controller?: {
    losses?: { payments?: string };
    fees?: { payer?: string };
    stripe_dashboard?: { type?: string };
    requirement_collection?: string;
  };
};
type SubscriptionMembership = {
  id: string;
  tenant_id: string;
  member_id: string;
  plan_id: string;
  stripe_price_id: string | null;
  stripe_paid_event_created_at: Date | string | null;
  stripe_status_event_created_at: Date | string | null;
  stripe_subscription_event_created_at: Date | string | null;
  current_period_start: Date | string;
  current_period_end: Date | string;
  stripe_last_paid_invoice_id: string | null;
  cancel_at_period_end: boolean;
  status: string;
};
type FreeSubscriptionResult = {
  membership: Record<string, unknown>;
  entitlement: Record<string, unknown>;
};

const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];
const toDate = (seconds: number): Date => new Date(seconds * 1000);

function subscriptionId(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value) {
    const id = (value as { id?: unknown }).id;
    return typeof id === "string" ? id : undefined;
  }
  return undefined;
}

/** Businesses on the Hammer content pack sell only its approved Stripe products. */
function approvedHammerProduct(planName: string, modules: unknown): string | undefined {
  return activeClub(parseModules(modules)).preset === HAMMER_PRESET
    ? findHammerPlan(planName, getTapPassBillingConfiguration().mode)?.productId
    : undefined;
}
const usesHammerProducts = (modules: unknown) => activeClub(parseModules(modules)).preset === HAMMER_PRESET;
const sandboxCheckoutAllowed = (modules: unknown) => activeClub(parseModules(modules)).sandboxCheckout;

export function invoiceLinePriceId(line: Stripe.InvoiceLineItem): string | undefined {
  const raw = line as unknown as {
    price?: unknown;
    pricing?: { price_details?: { price?: unknown } };
  };
  const legacyPrice = raw.price;
  if (typeof legacyPrice === "string") return legacyPrice;
  if (
    legacyPrice &&
    typeof legacyPrice === "object" &&
    "id" in legacyPrice &&
    typeof legacyPrice.id === "string"
  ) {
    return legacyPrice.id;
  }
  const details = raw.pricing?.price_details;
  return subscriptionId(details?.price);
}

export function paidInvoicePeriod(
  invoice: Stripe.Invoice,
  priceId: string,
): { start: Date; end: Date } | undefined {
  const line = invoice.lines.data.find(
    (item) => invoiceLinePriceId(item) === priceId && item.period?.start && item.period?.end,
  );
  return line?.period
    ? { start: toDate(line.period.start), end: toDate(line.period.end) }
    : undefined;
}

export function invoiceSubscriptionId(invoice: Stripe.Invoice): string | undefined {
  const legacy = subscriptionId(
    (invoice as Stripe.Invoice & { subscription?: unknown }).subscription,
  );
  if (legacy) return legacy;
  const details = invoice.parent?.subscription_details;
  return details ? subscriptionId(details.subscription) : undefined;
}

function assertBillingTestRuntime(operation: "checkout" | "connect"): void {
  if (process.env.NODE_ENV === "production" && operation === "connect") {
    throw new BillingRequestError(
      "LIVE_EXISTING_MERCHANT_REQUIRED",
      "Production billing can only verify and link the selected existing TapPass merchant.",
      409,
    );
  }
  if (
    process.env.NODE_ENV === "development" &&
    process.env.STRIPE_BILLING_TEST_MODE !== "true"
  ) {
    throw new BillingRequestError(
      "STRIPE_TEST_MODE_REQUIRED",
      `Set STRIPE_BILLING_TEST_MODE=true to use Stripe ${operation} in development.`,
      503,
    );
  }
}

export function buildStandardConnectAccountCreateParams(
  tenantId: string,
): Stripe.AccountCreateParams {
  // Standard Connect accounts map to full Dashboard access, account-paid Stripe
  // fees, and Stripe payment-loss liability. Billing never adds platform fees.
  return { type: "standard", metadata: { tenantId } };
}

export async function createStandardConnectAccount(
  tenantId: string,
  stripe: StripeBillingClient,
): Promise<Stripe.Account> {
  assertBillingTestRuntime("connect");
  const account = await stripe.accounts.create(
    buildStandardConnectAccountCreateParams(tenantId),
  );
  if (
    !isDirectChargeAccountCompatible(
      account as ConnectedAccountProperties,
      tenantId,
    )
  ) {
    throw new BillingRequestError(
      "STRIPE_ACCOUNT_INCOMPATIBLE",
      "Stripe did not create a Standard-compatible direct-charge account.",
      502,
    );
  }
  return account;
}

/**
 * Standard accounts use direct charges, pay their own Stripe fees, have full
 * Dashboard access, and leave payment negative-balance liability with Stripe.
 * Controller properties are checked too, including for legacy Standard accounts.
 */
export function isDirectChargeAccountCompatible(
  account: ConnectedAccountProperties,
  expectedTenantId?: string,
): boolean {
  const controller = account.controller;
  return (
    account.deleted !== true &&
    (!expectedTenantId ||
      account.metadata?.tenantId === expectedTenantId ||
      // The explicitly selected TapPass merchant is associated with its
      // tenant in our database. Do not mutate its Stripe metadata merely to
      // satisfy Tenvo's internally-owned tenant mapping.
      account.id === getTapPassBillingConfiguration().expectedConnectedAccountId) &&
    (account.type === "standard" || Boolean(controller)) &&
    controller?.losses?.payments === "stripe" &&
    controller.fees?.payer === "account" &&
    controller.stripe_dashboard?.type === "full" &&
    controller.requirement_collection === "stripe"
  );
}

export function buildDirectChargeCheckoutParams(input: {
  tenantId: string;
  memberId: string;
  planId: string;
  stripePriceId: string;
  returnState?: string;
  nativeReturnUrl?: string;
}): Stripe.Checkout.SessionCreateParams {
  const metadata = {
    tenantId: input.tenantId,
    memberId: input.memberId,
    planId: input.planId,
  };
  const checkoutUrl = (checkout: "return" | "cancelled") => {
    if(input.nativeReturnUrl){
      if(!isAllowedNativeReturn(input.nativeReturnUrl)) throw new Error("Native return URL is not allowed");
      return absoluteUrl("api", "/api/memberships/checkout-return?"+new URLSearchParams({app:input.nativeReturnUrl,checkout}).toString());
    }

    const query = new URLSearchParams({ member: "1", checkout });
    if (input.returnState) query.set("return_state", input.returnState);
    return absoluteUrl("admin", `/admin?${query.toString()}`);
  };
  return {
    mode: "subscription",
    line_items: [{ price: input.stripePriceId, quantity: 1 }],
    success_url: checkoutUrl("return"),
    cancel_url: checkoutUrl("cancelled"),
    metadata,
    subscription_data: { metadata },
  };
}

export async function createDirectChargeCheckoutSession(
  stripe: StripeBillingClient,
  input: {
    tenantId: string;
    memberId: string;
    planId: string;
    stripePriceId: string;
    stripeAccountId: string;
    returnState?: string;
  nativeReturnUrl?: string;
  },
): Promise<Stripe.Checkout.Session> {
  assertBillingTestRuntime("checkout");
  assertSelectedTapPassMerchantAccount(input.stripeAccountId);
  return stripe.checkout.sessions.create(
    buildDirectChargeCheckoutParams(input),
    { stripeAccount: input.stripeAccountId },
  );
}

export function assertSelectedTapPassMerchantAccount(accountId: string): void {
  const configuration = getTapPassBillingConfiguration();
  const accountAllowed = configuration.mode === "live"
    ? /^acct_[A-Za-z0-9]+$/.test(accountId)
    : accountId === configuration.expectedConnectedAccountId;
  if (!accountAllowed) {
    throw new BillingRequestError("TAPPASS_MERCHANT_ACCOUNT_MISMATCH",
      configuration.mode === "live"
        ? "Live billing requires a verified connected-account mapping."
        : "Sandbox billing is restricted to the selected TapPass test merchant. No other account was changed.",
      409);
  }
}

async function tenantForAccount(
  tx: Executor,
  stripeAccountId: string,
): Promise<{ id: string } | undefined> {
  const result = await tx.execute(sql`
    SELECT id FROM tenants
    WHERE stripe_account_id = ${stripeAccountId}
    LIMIT 2
  `);
  const tenants = rows<{ id: string }>(result);
  return tenants.length === 1 ? tenants[0] : undefined;
}

async function membershipIdentity(
  tx: Executor,
  stripeAccountId: string,
  metadata: Metadata,
): Promise<MembershipIdentity> {
  const tenant = await tenantForAccount(tx, stripeAccountId);
  if (
    !tenant ||
    metadata.tenantId !== tenant.id ||
    !metadata.memberId ||
    !metadata.planId
  ) {
    throw new Error("Stripe subscription metadata does not match its connected tenant.");
  }
  const result = await tx.execute(sql`
    SELECT
      t.id AS tenant_id, m.id AS member_id, p.id AS plan_id,
      t.slug AS tenant_slug, t.features->'modules' AS tenant_modules, p.name AS plan_name,
      t.operating_mode, p.program, p.price_cents, p.billing_cadence,
      p.stripe_price_id
    FROM tenants t
    JOIN members m ON m.tenant_id = t.id AND m.id = ${metadata.memberId}
    JOIN plans p ON p.tenant_id = t.id AND p.id = ${metadata.planId}
    WHERE t.id = ${tenant.id} AND t.stripe_account_id = ${stripeAccountId}
    LIMIT 1
  `);
  const identity = rows<MembershipIdentity>(result)[0];
  if (!identity) {
    throw new Error("Stripe subscription metadata does not match a connected plan.");
  }
  return identity;
}

function subscriptionPriceId(subscription: Stripe.Subscription): string | undefined {
  const price = subscription.items.data[0]?.price;
  return typeof price === "string" ? price : price?.id;
}

async function validateStripePrice(
  stripe: StripeBillingClient,
  stripeAccountId: string,
  stripePriceId: string,
  plan: Pick<MembershipIdentity, "price_cents" | "billing_cadence">,
  options: {
    requireActive?: boolean;
    requirePlanAmount?: boolean;
    expectedProductId?: string;
  } = {},
): Promise<Stripe.Price> {
  const price = await stripe.prices.retrieve(
    stripePriceId,
    {},
    { stripeAccount: stripeAccountId },
  );
  const recurring = price.recurring;
  const priceProductId =
    typeof price.product === "string"
      ? price.product
      : price.product && typeof price.product === "object"
        ? price.product.id
        : undefined;
  const cadenceMatches =
    plan.billing_cadence === "monthly"
      ? recurring?.interval === "month" && recurring.interval_count === 1
      : (recurring?.interval === "year" && recurring.interval_count === 1) ||
        (recurring?.interval === "month" && recurring.interval_count === 12);
  // Plans currently store integer USD cents. Do not silently accept a price
  // from another currency or a one-time price in a subscription plan.
  if (
    price.id !== stripePriceId ||
    (options.requireActive !== false && !price.active) ||
    (options.requirePlanAmount !== false &&
      price.unit_amount !== plan.price_cents) ||
    price.unit_amount === null ||
    price.unit_amount <= 0 ||
    price.currency.toLowerCase() !== "usd" ||
    (options.expectedProductId !== undefined &&
      priceProductId !== options.expectedProductId) ||
    (getTapPassBillingConfiguration().mode === "live"
      ? price.livemode !== true
      : price.livemode === true) ||
    !recurring ||
    !cadenceMatches
  ) {
    throw new BillingRequestError(
      "STRIPE_PRICE_MISMATCH",
      "The connected Stripe price does not match this paid plan.",
      409,
    );
  }
  return price;
}

async function retrieveSubscription(
  stripe: StripeBillingClient,
  stripeAccountId: string,
  id: string,
): Promise<Stripe.Subscription> {
  return stripe.subscriptions.retrieve(id, {}, { stripeAccount: stripeAccountId });
}

export async function createConnectAccountLink(
  tenantId: string,
  stripe: StripeBillingClient,
): Promise<{ url: string; accountId: string }> {
  assertBillingTestRuntime("connect");
  const tenantResult = await db.execute(sql`
    SELECT stripe_account_id FROM tenants WHERE id = ${tenantId} LIMIT 1
  `);
  const tenant = rows<{ stripe_account_id: string | null }>(tenantResult)[0];
  if (!tenant) throw new BillingRequestError("TENANT_NOT_FOUND", "Tenant not found.", 404);

  let accountId = tenant.stripe_account_id;
  if (accountId) {
    const account = await stripe.accounts.retrieve(accountId);
    if (
      !isDirectChargeAccountCompatible(
        account as ConnectedAccountProperties,
        tenantId,
      )
    ) {
      throw new BillingRequestError(
        "STRIPE_ACCOUNT_INCOMPATIBLE",
        "The connected account must be a Standard-compatible direct-charge account.",
        409,
      );
    }
  } else {
    const account = await createStandardConnectAccount(tenantId, stripe);
    accountId = account.id;
    await db.execute(sql`
      UPDATE tenants
      SET stripe_account_id = ${accountId}, stripe_onboarding_complete = false,
          updated_at = now()
      WHERE id = ${tenantId} AND stripe_account_id IS NULL
    `);
  }

  const link = await stripe.accountLinks.create({
    account: accountId,
    type: "account_onboarding",
    return_url: absoluteUrl("api", "/api/admin/stripe/connect/return"),
    refresh_url: absoluteUrl("api", "/api/admin/stripe/connect/refresh"),
  });
  return { url: link.url, accountId };
}

export async function completeConnectOnboarding(
  tenantId: string,
  stripe: StripeBillingClient,
): Promise<boolean> {
  assertBillingTestRuntime("connect");
  const result = await db.execute(sql`
    SELECT stripe_account_id FROM tenants WHERE id = ${tenantId} LIMIT 1
  `);
  const accountId = rows<{ stripe_account_id: string | null }>(result)[0]
    ?.stripe_account_id;
  if (!accountId) return false;
  const account = await stripe.accounts.retrieve(accountId);
  const complete = Boolean(
    isDirectChargeAccountCompatible(
      account as ConnectedAccountProperties,
      tenantId,
    ) &&
      account.details_submitted &&
      account.charges_enabled &&
      account.payouts_enabled,
  );
  await db.execute(sql`
    UPDATE tenants
    SET stripe_onboarding_complete = ${complete}, updated_at = now()
    WHERE id = ${tenantId} AND stripe_account_id = ${accountId}
  `);
  return complete;
}

async function createSubscriptionCheckoutUnlocked(
  tenantId: string,
  memberId: string,
  planId: string,
  stripe: StripeBillingClient,
  returnState?: string,
  nativeReturnUrl?: string,
): Promise<Stripe.Checkout.Session> {
  assertBillingTestRuntime("checkout");
  const result = await db.execute(sql`
    SELECT
      t.stripe_account_id, t.stripe_onboarding_complete, t.operating_mode, t.slug, t.features->'modules' AS modules,
      p.name AS plan_name,
      p.program, p.stripe_price_id, p.price_cents, p.billing_cadence
    FROM tenants t
    JOIN plans p ON p.tenant_id = t.id
    JOIN members m ON m.tenant_id = t.id AND m.id = ${memberId}
    WHERE t.id = ${tenantId} AND p.id = ${planId} AND p.active = true
    LIMIT 1
  `);
  const record = rows<{
    stripe_account_id: string | null;
    stripe_onboarding_complete: boolean;
    operating_mode: "loyalty" | "club";
    slug: string;
    modules: unknown;
    plan_name: string;
    program: "loyalty" | "club";
    stripe_price_id: string | null;
    price_cents: number;
    billing_cadence: "monthly" | "annual";
  }>(result)[0];
  if (!record) {
    throw new BillingRequestError("PLAN_NOT_FOUND", "The selected plan is unavailable.", 404);
  }
  if (
    record.program !== record.operating_mode ||
    (record.operating_mode === "club" && record.price_cents <= 0)
  ) {
    throw new BillingRequestError(
      "PLAN_PROGRAM_MISMATCH",
      "Only paid plans for this membership program can be checked out.",
      409,
    );
  }
  if (!record.stripe_account_id || !record.stripe_onboarding_complete) {
    throw new BillingRequestError(
      "STRIPE_ONBOARDING_INCOMPLETE",
      "This tenant has not completed compatible Stripe onboarding.",
      409,
    );
  }
  const billingConfiguration = getTapPassBillingConfiguration();
  if (billingConfiguration.mode === "sandbox") {
    assertSelectedTapPassMerchantAccount(record.stripe_account_id);
  }
  if (
    record.operating_mode !== "club" ||
    (billingConfiguration.mode === "sandbox" && !sandboxCheckoutAllowed(record.modules))
  ) {
    throw new BillingRequestError("HAMMER_CLUB_TENANT_REQUIRED",
      billingConfiguration.mode === "sandbox"
        ? "TapPass sandbox checkout is restricted to the Hammer club tenant."
        : "Stripe subscriptions are available only for active club plans.",
      403);
  }
  const connectedAccount = await stripe.accounts.retrieve(record.stripe_account_id);
  if (
    !isDirectChargeAccountCompatible(
      connectedAccount as ConnectedAccountProperties,
      tenantId,
    ) ||
    !connectedAccount.charges_enabled ||
    !connectedAccount.payouts_enabled
  ) {
    throw new BillingRequestError(
      "STRIPE_ACCOUNT_INCOMPATIBLE",
      "The connected Stripe account is not configured for direct charges.",
      409,
    );
  }
  if (record.price_cents <= 0 || !record.stripe_price_id) {
    throw new BillingRequestError(
      "PLAN_NOT_CONFIGURED_FOR_STRIPE",
      "The selected paid plan is not configured for online billing.",
      409,
    );
  }
  const expectedProductId = approvedHammerProduct(record.plan_name, record.modules);
  if (
    usesHammerProducts(record.modules) &&
    !expectedProductId
  ) {
    throw new BillingRequestError(
      "PLAN_NOT_CONFIGURED_FOR_STRIPE",
      "The paid Hammer plan does not have an approved existing product mapping.",
      409,
    );
  }
  await validateStripePrice(
    stripe,
    record.stripe_account_id,
    record.stripe_price_id,
    record,
    { expectedProductId },
  );
  return createDirectChargeCheckoutSession(stripe, {
      tenantId,
      memberId,
      planId,
      stripePriceId: record.stripe_price_id,
      stripeAccountId: record.stripe_account_id,
      ...(returnState ? { returnState } : {}),
      ...(nativeReturnUrl ? { nativeReturnUrl } : {}),
    });
}

export async function isComplimentaryLoyaltyPlan(
  tenantId: string,
  planId: string,
): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT p.price_cents, p.program, t.operating_mode
    FROM plans p
    JOIN tenants t ON t.id = p.tenant_id
    WHERE p.id = ${planId} AND p.tenant_id = ${tenantId} AND p.active = true
    LIMIT 1
  `);
  const plan = rows<{
    price_cents: number;
    program: "loyalty" | "club";
    operating_mode: "loyalty" | "club";
  }>(result)[0];
  if (!plan) {
    throw new BillingRequestError("PLAN_NOT_FOUND", "The selected plan is unavailable.", 404);
  }
  if (plan.program !== plan.operating_mode) {
    throw new BillingRequestError(
      "PLAN_PROGRAM_MISMATCH",
      "The selected plan does not belong to this membership program.",
      409,
    );
  }
  if (plan.price_cents === 0 && plan.program === "club") {
    throw new BillingRequestError(
      "CLUB_REQUIRES_PAID_PLAN",
      "Club memberships require a paid connected-account subscription.",
      409,
    );
  }
  return plan.price_cents === 0 && plan.program === "loyalty";
}

/**
 * Create a complimentary loyalty membership. Club subscriptions can never use
 * this legacy free-plan path, and only loyalty plans receive entitlements.
 */
async function createFreeSubscriptionUnlocked(
  tenantId: string,
  memberId: string,
  planId: string,
): Promise<FreeSubscriptionResult | null> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:${memberId}:${planId}`}))`,
    );
    const planResult = await tx.execute(sql`
      SELECT p.id, p.price_cents, p.billing_cadence, p.program, t.operating_mode
      FROM plans p
      JOIN tenants t ON t.id = p.tenant_id
      WHERE p.id = ${planId} AND p.tenant_id = ${tenantId} AND p.active = true
      LIMIT 1
      FOR SHARE OF p
    `);
    const plan = rows<{
      id: string;
      price_cents: number;
      billing_cadence: "monthly" | "annual";
      program: "loyalty" | "club";
      operating_mode: "loyalty" | "club";
    }>(planResult)[0];
    if (!plan) {
      throw new BillingRequestError("PLAN_NOT_FOUND", "The selected plan is unavailable.", 404);
    }
    if (plan.price_cents !== 0) return null;
    if (plan.operating_mode === "club" || plan.program === "club") {
      throw new BillingRequestError(
        "CLUB_REQUIRES_PAID_PLAN",
        "Club memberships require a paid connected-account subscription.",
        409,
      );
    }
    if (plan.program !== "loyalty" || plan.operating_mode !== "loyalty") {
      throw new BillingRequestError(
        "PLAN_PROGRAM_MISMATCH",
        "The selected plan does not belong to this membership program.",
        409,
      );
    }
    const existingResult = await tx.execute(sql`
      SELECT *
      FROM memberships
      WHERE tenant_id = ${tenantId}
        AND member_id = ${memberId}
        AND plan_id = ${planId}
        AND payment_source = 'comp'
        AND status = 'active'
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE
    `);
    let membership = rows<Record<string, unknown>>(existingResult)[0];
    if (!membership) {
      const periodStart = new Date();
      const periodEnd = new Date(periodStart);
      if (plan.billing_cadence === "annual") {
        periodEnd.setUTCFullYear(periodEnd.getUTCFullYear() + 1);
      } else {
        periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
      }
      const created = await tx.execute(sql`
        INSERT INTO memberships (
          tenant_id, member_id, plan_id, status, payment_source,
          current_period_start, current_period_end, next_billing_date,
          consecutive_periods
        )
        VALUES (
          ${tenantId}, ${memberId}, ${planId}, 'active', 'comp',
          ${periodStart}, ${periodEnd}, NULL, 1
        )
        RETURNING *
      `);
      membership = rows<Record<string, unknown>>(created)[0]!;
    }
    const entitlement = await issueEntitlement(
      tx,
      tenantId,
      String(membership.id),
    );
    return { membership, entitlement };
  });
}

export async function cancelSubscriptionAtPeriodEnd(
  tenantId: string,
  memberId: string,
  stripe: StripeBillingClient,
): Promise<{ membershipId: string; currentPeriodEnd: Date }> {
  assertBillingTestRuntime("checkout");
  const result = await db.execute(sql`
    SELECT m.id, m.external_subscription_id, m.current_period_end, t.slug, t.features->'modules' AS modules,
           m.stripe_account_id AS membership_stripe_account_id,
           t.stripe_account_id AS tenant_stripe_account_id
    FROM memberships m
    JOIN tenants t ON t.id = m.tenant_id
    WHERE m.tenant_id = ${tenantId} AND m.member_id = ${memberId}
      AND m.payment_source = 'stripe' AND m.status = 'active'
      AND m.external_subscription_id IS NOT NULL
    ORDER BY m.current_period_end DESC
    LIMIT 1
  `);
  const membership = rows<{
    id: string;
    external_subscription_id: string;
    current_period_end: Date;
    membership_stripe_account_id: string | null;
    tenant_stripe_account_id: string | null;
    slug: string;
    modules: unknown;
  }>(result)[0];
  if (
    !membership?.tenant_stripe_account_id ||
    (membership.membership_stripe_account_id &&
      membership.membership_stripe_account_id !== membership.tenant_stripe_account_id)
  ) {
    throw new BillingRequestError(
      "ACTIVE_STRIPE_MEMBERSHIP_NOT_FOUND",
      "No active Stripe membership was found for this tenant's verified connected account.",
      404,
    );
  }
  const billingConfiguration = getTapPassBillingConfiguration();
  if (billingConfiguration.mode === "sandbox") {
    assertSelectedTapPassMerchantAccount(membership.tenant_stripe_account_id);
  }
  if (
    billingConfiguration.mode === "sandbox" &&
    !sandboxCheckoutAllowed(membership.modules)
  ) {
    throw new BillingRequestError(
      "HAMMER_CLUB_TENANT_REQUIRED",
      "TapPass sandbox cancellation is restricted to the Hammer tenant.",
      403,
    );
  }
  await stripe.subscriptions.update(
    membership.external_subscription_id,
    { cancel_at_period_end: true },
    { stripeAccount: membership.tenant_stripe_account_id },
  );
  await db.execute(sql`
    UPDATE memberships
    SET cancel_at_period_end = true
    WHERE id = ${membership.id}
      AND tenant_id = ${tenantId}
      AND member_id = ${memberId}
      AND external_subscription_id = ${membership.external_subscription_id}
      AND payment_source = 'stripe'
      AND status = 'active'
  `);
  return {
    membershipId: membership.id,
    currentPeriodEnd: new Date(membership.current_period_end),
  };
}

function statusFromSubscriptionUpdate(
  status: Stripe.Subscription.Status,
  currentStatus: string,
): "active" | "past_due" | "canceled" | undefined {
  switch (status) {
    case "canceled":
      return "canceled";
    case "active":
      return currentStatus === "active" ? "active" : "past_due";
    case "past_due":
    case "unpaid":
    case "incomplete":
    case "incomplete_expired":
    case "paused":
    case "trialing":
      return "past_due";
    default:
      return undefined;
  }
}

function statusFromFailedInvoice(
  status: Stripe.Subscription.Status,
): "past_due" | "canceled" | undefined {
  switch (status) {
    case "canceled":
      return "canceled";
    case "active":
    case "past_due":
    case "unpaid":
    case "incomplete":
    case "incomplete_expired":
    case "paused":
    case "trialing":
      return "past_due";
    default:
      return undefined;
  }
}

async function existingSubscriptionMembership(
  tx: Executor,
  stripeAccountId: string,
  subscriptionId: string,
): Promise<SubscriptionMembership | undefined> {
  const result = await tx.execute(sql`
    SELECT id, tenant_id, member_id, plan_id, stripe_price_id,
           stripe_paid_event_created_at, stripe_status_event_created_at,
           stripe_subscription_event_created_at, current_period_start,
           current_period_end,
           stripe_last_paid_invoice_id, cancel_at_period_end, status
    FROM memberships
    WHERE stripe_account_id = ${stripeAccountId}
      AND external_subscription_id = ${subscriptionId}
    LIMIT 1
    FOR UPDATE
  `);
  return rows<SubscriptionMembership>(result)[0];
}

function assertExistingIdentity(
  existing: SubscriptionMembership,
  identity: MembershipIdentity,
): void {
  if (
    existing.tenant_id !== identity.tenant_id ||
    existing.member_id !== identity.member_id ||
    existing.plan_id !== identity.plan_id
  ) {
    throw new Error("Stripe subscription metadata cannot rebind an existing membership.");
  }
}

function eventIsOlder(
  incoming: Date,
  previous: Date | string | null,
): boolean {
  if (!previous) return false;
  return new Date(previous).getTime() > incoming.getTime();
}

function eventIsSameSecond(
  incoming: Date,
  previous: Date | string | null,
): boolean {
  return Boolean(
    previous && new Date(previous).getTime() === incoming.getTime(),
  );
}

async function recordStripeEvent(
  tx: Executor,
  event: Stripe.Event,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO webhook_events (id, stripe_account_id, type)
    VALUES (${event.id}, ${event.account ?? null}, ${event.type})
  `);
}

async function processPaidInvoice(
  tx: Executor,
  invoice: Stripe.Invoice,
  stripe: StripeBillingClient,
  stripeAccountId: string,
  eventCreatedAt: Date,
): Promise<void> {
  if (invoice.status !== "paid" || invoice.amount_paid <= 0) return;
  const id = invoiceSubscriptionId(invoice);
  if (!id) throw new Error("Paid invoice is missing its subscription context.");

  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`${stripeAccountId}:${id}`}))`);
  const subscription = await retrieveSubscription(stripe, stripeAccountId, id);
  if (subscription.status !== "active") return;
  const metadata = subscription.metadata as Metadata;
  const identity = await membershipIdentity(tx, stripeAccountId, metadata);
  if (
    usesHammerProducts(identity.tenant_modules) &&
    identity.plan_name.endsWith(" (Paid)") &&
    !approvedHammerProduct(identity.plan_name, identity.tenant_modules)
  ) {
    throw new Error(
      "Hammer paid plan is not associated with an approved existing product.",
    );
  }
  const existing = await existingSubscriptionMembership(tx, stripeAccountId, id);
  if (existing) {
    assertExistingIdentity(existing, identity);
    if (eventIsOlder(eventCreatedAt, existing.stripe_paid_event_created_at)) return;
    if (existing.status === "canceled") return;
    if (
      existing.status === "past_due" &&
      eventIsOlder(eventCreatedAt, existing.stripe_status_event_created_at)
    ) {
      return;
    }
  } else if (identity.program !== identity.operating_mode) {
    throw new Error("New Stripe subscriptions must match the tenant's active program.");
  }

  const stripePriceId = subscriptionPriceId(subscription);
  const expectedPriceId = existing?.stripe_price_id ?? identity.stripe_price_id;
  if (!stripePriceId || !expectedPriceId || stripePriceId !== expectedPriceId) {
    throw new Error("Paid subscription price does not match the connected membership plan.");
  }
  const period = paidInvoicePeriod(invoice, stripePriceId);
  if (!period || period.end.getTime() <= Date.now()) return;
  if (
    existing &&
    (period.end.getTime() < new Date(existing.current_period_end).getTime() ||
      period.start.getTime() < new Date(existing.current_period_start).getTime())
  ) {
    return;
  }
  const price = await validateStripePrice(
    stripe,
    stripeAccountId,
    stripePriceId,
    identity,
    {
      requireActive: !existing,
      requirePlanAmount: !existing || !existing.stripe_price_id,
      expectedProductId: approvedHammerProduct(
        identity.plan_name,
        identity.tenant_modules,
      ),
    },
  );
  if (
    invoice.currency.toLowerCase() !== "usd" ||
    invoice.amount_paid !== price.unit_amount ||
    invoice.amount_paid <= 0
  ) {
    throw new Error("Paid invoice amount or currency does not match the connected plan price.");
  }

  if (existing) {
    if (existing.stripe_last_paid_invoice_id === invoice.id) return;
    await tx.execute(sql`
      UPDATE memberships
      SET status = 'active',
          stripe_price_id = ${stripePriceId},
          stripe_paid_at = ${eventCreatedAt},
          stripe_last_paid_invoice_id = ${invoice.id},
           stripe_event_created_at = GREATEST(
             COALESCE(stripe_event_created_at, ${eventCreatedAt}),
             ${eventCreatedAt}
           ),
           stripe_paid_event_created_at = ${eventCreatedAt},
          cancel_at_period_end = ${subscription.cancel_at_period_end},
          current_period_start = ${period.start},
          current_period_end = ${period.end},
          next_billing_date = ${period.end},
          canceled_at = NULL,
          consecutive_periods = CASE
            WHEN current_period_end < ${period.end}
              THEN consecutive_periods + 1
            ELSE consecutive_periods
          END,
          updated_at = now()
      WHERE id = ${existing.id}
    `);
  } else {
    const created = await tx.execute(sql`
      INSERT INTO memberships (
        tenant_id, member_id, plan_id, status, payment_source,
        external_subscription_id, stripe_account_id, stripe_price_id,
        stripe_paid_at, stripe_last_paid_invoice_id, stripe_event_created_at,
        stripe_paid_event_created_at,
        cancel_at_period_end, current_period_start, current_period_end,
        next_billing_date, consecutive_periods
      )
      VALUES (
        ${identity.tenant_id}, ${identity.member_id}, ${identity.plan_id},
        'active', 'stripe', ${id}, ${stripeAccountId}, ${stripePriceId},
        ${eventCreatedAt}, ${invoice.id}, ${eventCreatedAt}, ${eventCreatedAt},
        ${subscription.cancel_at_period_end}, ${period.start}, ${period.end},
        ${period.end}, 1
      )
      RETURNING id
    `);
    const createdMembership = rows<{ id: string }>(created)[0];
    if (!createdMembership) throw new Error("Stripe membership could not be persisted.");
    if (
      identity.program === "loyalty" &&
      identity.operating_mode === "loyalty"
    ) {
      await issueEntitlement(tx, identity.tenant_id, createdMembership.id);
    }
    return;
  }

  if (identity.program === "loyalty" && identity.operating_mode === "loyalty") {
    await issueEntitlement(tx, identity.tenant_id, existing.id);
  }
}

async function updateSubscriptionStatus(
  tx: Executor,
  stripeAccountId: string,
  subscription: Stripe.Subscription,
  eventCreatedAt: Date,
): Promise<void> {
  const existing = await existingSubscriptionMembership(
    tx,
    stripeAccountId,
    subscription.id,
  );
  if (!existing) return;
  const identity = await membershipIdentity(
    tx,
    stripeAccountId,
    subscription.metadata as Metadata,
  );
  assertExistingIdentity(existing, identity);
  const nextStatus = statusFromSubscriptionUpdate(
    subscription.status,
    existing.status,
  );
  if (!nextStatus) return;
  if (existing.status === "canceled" && subscription.status !== "canceled") return;

  const scheduleIsOlder = eventIsOlder(
    eventCreatedAt,
    existing.stripe_subscription_event_created_at,
  );
  if (
    subscription.status === "active" &&
    existing.status === "past_due" &&
    eventIsOlder(eventCreatedAt, existing.stripe_status_event_created_at)
  ) {
    return;
  }
  if (subscription.status !== "canceled" && subscription.status !== "active") {
    const paidEventAt = existing.stripe_paid_event_created_at;
    if (
      paidEventAt &&
      new Date(paidEventAt).getTime() >= eventCreatedAt.getTime()
    ) {
      return;
    }
  }
  if (scheduleIsOlder && subscription.status === "active") return;
  const cancelAtPeriodEnd = scheduleIsOlder
    ? existing.cancel_at_period_end
    : eventIsSameSecond(
          eventCreatedAt,
          existing.stripe_subscription_event_created_at,
        )
      ? existing.cancel_at_period_end || subscription.cancel_at_period_end
      : subscription.cancel_at_period_end;
  const shouldRecordIneligibleStatus =
    subscription.status !== "active" && subscription.status !== "canceled";
  await tx.execute(sql`
    UPDATE memberships
    SET status = ${nextStatus}::membership_status,
        stripe_event_created_at = GREATEST(
          COALESCE(stripe_event_created_at, ${eventCreatedAt}),
          ${eventCreatedAt}
        ),
        stripe_subscription_event_created_at = GREATEST(
          COALESCE(stripe_subscription_event_created_at, ${eventCreatedAt}),
          ${eventCreatedAt}
        ),
        stripe_status_event_created_at = CASE
          WHEN ${shouldRecordIneligibleStatus} OR ${subscription.status === "canceled"}
            THEN GREATEST(
              COALESCE(stripe_status_event_created_at, ${eventCreatedAt}),
              ${eventCreatedAt}
            )
          ELSE stripe_status_event_created_at
        END,
        cancel_at_period_end = ${cancelAtPeriodEnd},
        next_billing_date = CASE WHEN ${nextStatus} = 'canceled' THEN NULL ELSE next_billing_date END,
        canceled_at = CASE
          WHEN ${nextStatus} = 'canceled' THEN COALESCE(canceled_at, ${eventCreatedAt})
          ELSE NULL
        END,
        updated_at = now()
    WHERE id = ${existing.id}
  `);
}

async function invalidateForFailedInvoice(
  tx: Executor,
  stripeAccountId: string,
  invoice: Stripe.Invoice,
  stripe: StripeBillingClient,
  eventCreatedAt: Date,
): Promise<void> {
  const id = invoiceSubscriptionId(invoice);
  if (!id) throw new Error("Failed invoice is missing its subscription context.");
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`${stripeAccountId}:${id}`}))`);
  const subscription = await retrieveSubscription(stripe, stripeAccountId, id);
  const existing = await existingSubscriptionMembership(tx, stripeAccountId, id);
  if (!existing) return;
  const identity = await membershipIdentity(
    tx,
    stripeAccountId,
    subscription.metadata as Metadata,
  );
  assertExistingIdentity(existing, identity);
  const status = statusFromFailedInvoice(subscription.status);
  if (!status) return;
  if (existing.status === "canceled" && status !== "canceled") return;
  if (status !== "canceled") {
    const paidEventAt = existing.stripe_paid_event_created_at;
    if (
      paidEventAt &&
      new Date(paidEventAt).getTime() >= eventCreatedAt.getTime()
    ) {
      return;
    }
  }
  await tx.execute(sql`
    UPDATE memberships
    SET status = ${status}::membership_status,
        stripe_event_created_at = GREATEST(
          COALESCE(stripe_event_created_at, ${eventCreatedAt}),
          ${eventCreatedAt}
        ),
        stripe_status_event_created_at = GREATEST(
          COALESCE(stripe_status_event_created_at, ${eventCreatedAt}),
          ${eventCreatedAt}
        ),
        next_billing_date = CASE WHEN ${status} = 'canceled' THEN NULL ELSE current_period_end END,
        canceled_at = CASE
          WHEN ${status} = 'canceled' THEN COALESCE(canceled_at, ${eventCreatedAt})
          ELSE NULL
        END,
        updated_at = now()
    WHERE id = ${existing.id}
  `);
}

export async function processStripeEvent(
  event: Stripe.Event,
  stripe: StripeBillingClient,
): Promise<"processed" | "duplicate"> {
  const configuration = getTapPassBillingConfiguration();
  if (event.livemode !== (configuration.mode === "live")) {
    throw new Error(`Stripe event mode does not match TapPass ${configuration.mode} billing.`);
  }
  const stripeAccountId = event.account;
  if (!stripeAccountId) {
    throw new Error("Stripe event is missing connected-account context.");
  }
  const eventCreatedAt = toDate(event.created);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${event.id}))`);
    const tenant = await tenantForAccount(tx, stripeAccountId);
    if (!tenant) {
      throw new UnknownStripeConnectedAccountError();
    }
    const duplicate = await tx.execute(sql`
      SELECT id FROM webhook_events WHERE id = ${event.id} LIMIT 1
    `);
    if (rows(duplicate)[0]) return "duplicate";

    if (event.type === "invoice.paid") {
      await processPaidInvoice(
        tx,
        event.data.object as Stripe.Invoice,
        stripe,
        stripeAccountId,
        eventCreatedAt,
      );
    } else if (event.type === "invoice.payment_failed") {
      await invalidateForFailedInvoice(
        tx,
        stripeAccountId,
        event.data.object as Stripe.Invoice,
        stripe,
        eventCreatedAt,
      );
    } else if (
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      await updateSubscriptionStatus(
        tx,
        stripeAccountId,
        event.data.object as Stripe.Subscription,
        eventCreatedAt,
      );
    }
    // Checkout completion and async-payment session events are intentionally
    // recorded without changing coverage. Only a verified paid invoice activates.
    await recordStripeEvent(tx, event);
    return "processed";
  });
}

export class UnknownStripeConnectedAccountError extends Error {
  constructor() {
    super("Stripe connected account is not mapped to exactly one Tenvo tenant.");
    this.name = "UnknownStripeConnectedAccountError";
  }
}

export class BillingRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "BillingRequestError";
  }
}

export async function stripeClient(): Promise<Stripe> {
  return getStripeClient();
}
export async function createSubscriptionCheckout(tenantId:string,memberId:string,planId:string,stripe:StripeBillingClient,returnState?:string,nativeReturnUrl?:string):Promise<Stripe.Checkout.Session>{
 return withMemberLifecycleLock(tenantId,memberId,async client=>{
  await assertMemberCanSubscribe(client,tenantId,memberId);
  return createSubscriptionCheckoutUnlocked(tenantId,memberId,planId,stripe,returnState,nativeReturnUrl);
 });
}
export async function createFreeSubscription(tenantId:string,memberId:string,planId:string):Promise<FreeSubscriptionResult|null>{
 return withMemberLifecycleLock(tenantId,memberId,async client=>{
  await assertMemberCanSubscribe(client,tenantId,memberId);
  return createFreeSubscriptionUnlocked(tenantId,memberId,planId);
 });
}

async function assertMemberCanSubscribe(client: Parameters<typeof assertLifecycleCanSubscribe>[0],tenantId:string,memberId:string){
 try{await assertLifecycleCanSubscribe(client,tenantId,memberId);}
 catch(e){if(e && typeof e==='object' && 'code' in e && e.code==='ACCOUNT_DELETION_PENDING')throw new BillingRequestError('ACCOUNT_DELETION_PENDING','Account deletion is in progress. New memberships are unavailable.',409);throw e;}
}
