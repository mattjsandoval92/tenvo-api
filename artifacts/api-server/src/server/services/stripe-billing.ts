import Stripe from "stripe";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { absoluteUrl } from "../../config/base-urls";
import { issueEntitlement, rollPeriod } from "./entitlements";
import { getStripeClient } from "../stripe-client";

type Executor = Pick<typeof db, "execute">;
type StripeClient = Pick<Stripe, "accounts" | "accountLinks" | "checkout" | "subscriptions">;
type Metadata = Record<string, string>;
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

function subscriptionPeriod(subscription: Stripe.Subscription): {
  start: Date;
  end: Date;
} {
  const item = subscription.items.data[0] as Stripe.SubscriptionItem | undefined;
  const raw = subscription as Stripe.Subscription & {
    current_period_start?: number;
    current_period_end?: number;
  };
  const start = item?.current_period_start ?? raw.current_period_start;
  const end = item?.current_period_end ?? raw.current_period_end;
  if (!start || !end) throw new Error("Stripe subscription period is missing.");
  return { start: toDate(start), end: toDate(end) };
}

function invoicePeriod(invoice: Stripe.Invoice): { start: Date; end: Date } | undefined {
  const recurringLine = invoice.lines.data.find(
    (line) => line.period?.start && line.period?.end,
  );
  return recurringLine?.period
    ? { start: toDate(recurringLine.period.start), end: toDate(recurringLine.period.end) }
    : undefined;
}

function invoiceSubscriptionId(invoice: Stripe.Invoice): string | undefined {
  const legacy = subscriptionId(
    (invoice as Stripe.Invoice & { subscription?: unknown }).subscription,
  );
  if (legacy) return legacy;
  const details = invoice.parent?.subscription_details;
  return details ? subscriptionId(details.subscription) : undefined;
}

async function tenantForAccount(
  tx: Executor,
  stripeAccountId: string | undefined,
): Promise<{ id: string } | undefined> {
  if (!stripeAccountId) return undefined;
  const result = await tx.execute(sql`
    SELECT id FROM tenants
    WHERE stripe_account_id = ${stripeAccountId}
      AND stripe_onboarding_complete = true
    LIMIT 1
  `);
  return rows<{ id: string }>(result)[0];
}

async function upsertMembershipFromSubscription(
  tx: Executor,
  stripeAccountId: string,
  subscription: Stripe.Subscription,
  status: "active" | "past_due" | "canceled",
  eventCreatedAt: Date,
): Promise<{ id: string; tenant_id: string }> {
  const metadata = subscription.metadata as Metadata;
  const tenant = await tenantForAccount(tx, stripeAccountId);
  if (
    !tenant ||
    metadata.tenantId !== tenant.id ||
    !metadata.memberId ||
    !metadata.planId
  ) {
    throw new Error("Stripe subscription metadata does not match a connected tenant.");
  }
  const period = subscriptionPeriod(subscription);
  const result = await tx.execute(sql`
    INSERT INTO memberships (
      tenant_id, member_id, plan_id, status, payment_source,
      external_subscription_id, current_period_start, current_period_end,
      next_billing_date, canceled_at, consecutive_periods, stripe_event_created_at
    )
    SELECT
      ${tenant.id}, m.id, p.id, ${status}::membership_status, 'stripe',
      ${subscription.id}, ${period.start}, ${period.end},
      ${status === "active" ? period.end : null},
      ${status === "canceled" ? new Date() : null},
      1, ${eventCreatedAt}
    FROM members m
    JOIN plans p ON p.id = ${metadata.planId} AND p.tenant_id = m.tenant_id
    WHERE m.id = ${metadata.memberId} AND m.tenant_id = ${tenant.id}
    ON CONFLICT (external_subscription_id) DO UPDATE SET
      status = EXCLUDED.status,
      current_period_start = EXCLUDED.current_period_start,
      current_period_end = EXCLUDED.current_period_end,
      next_billing_date = EXCLUDED.next_billing_date,
      canceled_at = EXCLUDED.canceled_at,
      stripe_event_created_at = EXCLUDED.stripe_event_created_at,
      updated_at = now()
    WHERE memberships.stripe_event_created_at IS NULL
       OR memberships.stripe_event_created_at <= EXCLUDED.stripe_event_created_at
    RETURNING id, tenant_id
  `);
  let membership = rows<{ id: string; tenant_id: string }>(result)[0];
  if (!membership) {
    const existing = await tx.execute(sql`
      SELECT m.id, m.tenant_id
      FROM memberships m
      JOIN tenants t ON t.id = m.tenant_id
      WHERE m.external_subscription_id = ${subscription.id}
        AND t.stripe_account_id = ${stripeAccountId}
      LIMIT 1
    `);
    membership = rows<{ id: string; tenant_id: string }>(existing)[0];
    if (!membership) throw new Error("Stripe membership identity is invalid.");
    return membership;
  }
  if (status === "active") {
    await issueEntitlement(tx, membership.tenant_id, membership.id);
  }
  return membership;
}

async function retrieveSubscription(
  stripe: StripeClient,
  stripeAccountId: string,
  id: string,
): Promise<Stripe.Subscription> {
  return stripe.subscriptions.retrieve(id, {}, { stripeAccount: stripeAccountId });
}

export async function createConnectAccountLink(
  tenantId: string,
  stripe: StripeClient,
): Promise<{ url: string; accountId: string }> {
  const tenantResult = await db.execute(sql`
    SELECT stripe_account_id FROM tenants WHERE id = ${tenantId} LIMIT 1
  `);
  const tenant = rows<{ stripe_account_id: string | null }>(tenantResult)[0];
  if (!tenant) throw new Error("Tenant not found.");

  let accountId = tenant.stripe_account_id;
  if (!accountId) {
    const account = await stripe.accounts.create({
      type: "standard",
      metadata: { tenantId },
    });
    accountId = account.id;
    await db.execute(sql`
      UPDATE tenants
      SET stripe_account_id = ${accountId}, stripe_onboarding_complete = false,
          updated_at = now()
      WHERE id = ${tenantId}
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
  stripe: StripeClient,
): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT stripe_account_id FROM tenants WHERE id = ${tenantId} LIMIT 1
  `);
  const accountId = rows<{ stripe_account_id: string | null }>(result)[0]
    ?.stripe_account_id;
  if (!accountId) return false;
  const account = await stripe.accounts.retrieve(accountId);
  const complete = Boolean(
    !account.deleted &&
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

export async function createSubscriptionCheckout(
  tenantId: string,
  memberId: string,
  planId: string,
  stripe: StripeClient,
): Promise<Stripe.Checkout.Session> {
  const result = await db.execute(sql`
    SELECT t.stripe_account_id, t.stripe_onboarding_complete, p.stripe_price_id
    FROM tenants t
    JOIN plans p ON p.tenant_id = t.id
    WHERE t.id = ${tenantId} AND p.id = ${planId} AND p.active = true
    LIMIT 1
  `);
  const record = rows<{
    stripe_account_id: string | null;
    stripe_onboarding_complete: boolean;
    stripe_price_id: string | null;
  }>(result)[0];
  if (!record) throw new BillingRequestError("PLAN_NOT_FOUND", "The selected plan is unavailable.", 404);
  if (!record.stripe_account_id || !record.stripe_onboarding_complete) {
    throw new BillingRequestError(
      "STRIPE_ONBOARDING_INCOMPLETE",
      "This tenant has not completed Stripe onboarding.",
      409,
    );
  }
  if (!record.stripe_price_id) {
    throw new BillingRequestError(
      "PLAN_NOT_CONFIGURED_FOR_STRIPE",
      "The selected plan is not configured for online billing.",
      409,
    );
  }
  const metadata = { tenantId, memberId, planId };
  return stripe.checkout.sessions.create(
    {
      mode: "subscription",
      line_items: [{ price: record.stripe_price_id, quantity: 1 }],
      success_url: absoluteUrl("app", "/membership?checkout=success"),
      cancel_url: absoluteUrl("app", "/membership?checkout=cancelled"),
      metadata,
      subscription_data: { metadata },
    },
    { stripeAccount: record.stripe_account_id },
  );
}

/**
 * Creates an active complimentary membership for a free plan.
 * Returns null for a paid plan so the caller can continue to Stripe Checkout.
 */
export async function createFreeSubscription(
  tenantId: string,
  memberId: string,
  planId: string,
): Promise<FreeSubscriptionResult | null> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:${memberId}:${planId}`}))`,
    );
    const planResult = await tx.execute(sql`
      SELECT id, price_cents, billing_cadence
      FROM plans
      WHERE id = ${planId} AND tenant_id = ${tenantId} AND active = true
      LIMIT 1
      FOR SHARE
    `);
    const plan = rows<{
      id: string;
      price_cents: number;
      billing_cadence: "monthly" | "annual";
    }>(planResult)[0];
    if (!plan) {
      throw new BillingRequestError(
        "PLAN_NOT_FOUND",
        "The selected plan is unavailable.",
        404,
      );
    }
    if (plan.price_cents !== 0) return null;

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
  stripe: StripeClient,
): Promise<{ membershipId: string; currentPeriodEnd: Date }> {
  const result = await db.execute(sql`
    SELECT m.id, m.external_subscription_id, m.current_period_end,
           t.stripe_account_id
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
    stripe_account_id: string | null;
  }>(result)[0];
  if (!membership?.stripe_account_id) {
    throw new BillingRequestError(
      "ACTIVE_STRIPE_MEMBERSHIP_NOT_FOUND",
      "No active Stripe membership was found.",
      404,
    );
  }
  await stripe.subscriptions.update(
    membership.external_subscription_id,
    { cancel_at_period_end: true },
    { stripeAccount: membership.stripe_account_id },
  );
  return {
    membershipId: membership.id,
    currentPeriodEnd: new Date(membership.current_period_end),
  };
}

export async function processStripeEvent(
  event: Stripe.Event,
  stripe: StripeClient,
): Promise<"processed" | "duplicate"> {
  const stripeAccountId = event.account;
  const eventCreatedAt = toDate(event.created);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${event.id}))`);
    const duplicate = await tx.execute(sql`
      SELECT id FROM webhook_events WHERE id = ${event.id} LIMIT 1
    `);
    if (rows(duplicate)[0]) return "duplicate";

    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;
      const id = subscriptionId(session.subscription);
      if (!stripeAccountId || !id) throw new Error("Checkout event is missing subscription context.");
      const subscription = await retrieveSubscription(stripe, stripeAccountId, id);
      await upsertMembershipFromSubscription(
        tx,
        stripeAccountId,
        subscription,
        "active",
        eventCreatedAt,
      );
    } else if (event.type === "invoice.paid") {
      const invoice = event.data.object as Stripe.Invoice;
      const id = invoiceSubscriptionId(invoice);
      if (!stripeAccountId || !id) throw new Error("Invoice event is missing subscription context.");
      const found = await tx.execute(sql`
        SELECT m.id, m.tenant_id, m.stripe_event_created_at
        FROM memberships m
        JOIN tenants t ON t.id = m.tenant_id
        WHERE m.external_subscription_id = ${id}
          AND t.stripe_account_id = ${stripeAccountId}
        LIMIT 1
        FOR UPDATE OF m
      `);
      let membership = rows<{
        id: string;
        tenant_id: string;
        stripe_event_created_at: Date | null;
      }>(found)[0];
      if (!membership) {
        const subscription = await retrieveSubscription(stripe, stripeAccountId, id);
        const recovered = await upsertMembershipFromSubscription(
          tx,
          stripeAccountId,
          subscription,
          "active",
          eventCreatedAt,
        );
        membership = { ...recovered, stripe_event_created_at: null };
      }
      const period = invoicePeriod(invoice);
      const stale =
        membership.stripe_event_created_at &&
        new Date(membership.stripe_event_created_at) > eventCreatedAt;
      if (period && !stale) {
        await tx.execute(sql`
          UPDATE memberships SET stripe_event_created_at = ${eventCreatedAt}
          WHERE id = ${membership.id}
        `);
        await rollPeriod(
          membership.tenant_id,
          membership.id,
          period.start,
          period.end,
          tx,
        );
      }
    } else if (event.type === "invoice.payment_failed") {
      const invoice = event.data.object as Stripe.Invoice;
      const id = invoiceSubscriptionId(invoice);
      if (!stripeAccountId || !id) throw new Error("Invoice event is missing subscription context.");
      const updated = await tx.execute(sql`
        UPDATE memberships m
        SET status = 'past_due', stripe_event_created_at = ${eventCreatedAt},
            updated_at = now()
        FROM tenants t
        WHERE m.external_subscription_id = ${id}
          AND t.id = m.tenant_id
          AND t.stripe_account_id = ${stripeAccountId}
          AND (m.stripe_event_created_at IS NULL OR m.stripe_event_created_at <= ${eventCreatedAt})
        RETURNING m.id
      `);
      if (!rows(updated)[0]) {
        const existing = await tx.execute(sql`
          SELECT m.id FROM memberships m
          JOIN tenants t ON t.id = m.tenant_id
          WHERE m.external_subscription_id = ${id}
            AND t.stripe_account_id = ${stripeAccountId}
          LIMIT 1
        `);
        if (rows(existing)[0]) {
          await tx.execute(sql`
            INSERT INTO webhook_events (id, stripe_account_id, type)
            VALUES (${event.id}, ${stripeAccountId}, ${event.type})
          `);
          return "processed";
        }
        const subscription = await retrieveSubscription(stripe, stripeAccountId, id);
        await upsertMembershipFromSubscription(
          tx,
          stripeAccountId,
          subscription,
          "past_due",
          eventCreatedAt,
        );
      }
    } else if (event.type === "customer.subscription.deleted") {
      const subscription = event.data.object as Stripe.Subscription;
      if (!stripeAccountId) throw new Error("Subscription event is missing account context.");
      const updated = await tx.execute(sql`
        UPDATE memberships
        SET status = 'canceled', canceled_at = now(), next_billing_date = NULL,
            stripe_event_created_at = ${eventCreatedAt}, updated_at = now()
        FROM tenants t
        WHERE memberships.external_subscription_id = ${subscription.id}
          AND t.id = memberships.tenant_id
          AND t.stripe_account_id = ${stripeAccountId}
          AND (memberships.stripe_event_created_at IS NULL
            OR memberships.stripe_event_created_at <= ${eventCreatedAt})
        RETURNING memberships.id
      `);
      if (!rows(updated)[0]) {
        const existing = await tx.execute(sql`
          SELECT m.id FROM memberships m
          JOIN tenants t ON t.id = m.tenant_id
          WHERE m.external_subscription_id = ${subscription.id}
            AND t.stripe_account_id = ${stripeAccountId}
          LIMIT 1
        `);
        if (rows(existing)[0]) {
          await tx.execute(sql`
            INSERT INTO webhook_events (id, stripe_account_id, type)
            VALUES (${event.id}, ${stripeAccountId}, ${event.type})
          `);
          return "processed";
        }
        await upsertMembershipFromSubscription(
          tx,
          stripeAccountId,
          subscription,
          "canceled",
          eventCreatedAt,
        );
      }
    }

    await tx.execute(sql`
      INSERT INTO webhook_events (id, stripe_account_id, type)
      VALUES (${event.id}, ${stripeAccountId ?? null}, ${event.type})
    `);
    return "processed";
  });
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