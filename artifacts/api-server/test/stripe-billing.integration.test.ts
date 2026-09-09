import Stripe from "stripe";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  cancelSubscriptionAtPeriodEnd,
  createFreeSubscription,
  processStripeEvent,
} from "../src/server/services/stripe-billing";

const suffix = randomUUID();
const stripeAccountId = `acct_test_${suffix}`;
let tenantId = "";
let planId = "";
let freePlanId = "";
let memberId = "";
let freeMemberId = "";
let recoveryMemberId = "";

const subscriptions = new Map<string, Stripe.Subscription>();
const updateSubscription = vi.fn(
  async (
    _id: string,
    _params: { cancel_at_period_end: boolean },
    _options: unknown,
  ) => ({ id: "updated" }),
);
const fakeStripe = {
  accounts: {},
  accountLinks: {},
  checkout: {},
  subscriptions: {
    retrieve: vi.fn(async (id: string) => {
      const subscription = subscriptions.get(id);
      if (!subscription) throw new Error(`Missing fake subscription: ${id}`);
      return subscription;
    }),
    update: updateSubscription,
  },
} as unknown as Parameters<typeof processStripeEvent>[1];

const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];

function subscription(
  id: string,
  forMemberId: string,
  start: number,
  end: number,
): Stripe.Subscription {
  return {
    id,
    object: "subscription",
    metadata: { tenantId, memberId: forMemberId, planId },
    items: {
      object: "list",
      data: [
        {
          id: `si_${id}`,
          object: "subscription_item",
          current_period_start: start,
          current_period_end: end,
        },
      ],
      has_more: false,
      url: `/v1/subscription_items?subscription=${id}`,
    },
  } as unknown as Stripe.Subscription;
}

function event(
  id: string,
  type: Stripe.Event.Type,
  object: object,
  created = Math.floor(Date.now() / 1000),
): Stripe.Event {
  return {
    id,
    object: "event",
    account: stripeAccountId,
    api_version: "2026-02-25.clover",
    created,
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type,
  } as Stripe.Event;
}

describe("Stripe Connect subscription billing", () => {
  beforeAll(async () => {
    const tenant = await db.execute(sql`
      INSERT INTO tenants (
        slug, name, stripe_account_id, stripe_onboarding_complete
      ) VALUES (
        ${`stripe-${suffix}`}, 'Stripe billing tests', ${stripeAccountId}, true
      ) RETURNING id
    `);
    tenantId = rows<{ id: string }>(tenant)[0]!.id;

    const plan = await db.execute(sql`
      INSERT INTO plans (
        tenant_id, name, price_cents, billing_cadence, benefits,
        active, sort_order, stripe_price_id
      ) VALUES (
        ${tenantId}, 'Connected plan', 2500, 'monthly',
        '[{"key":"visit","type":"countable","quantity":2,"period":"monthly"}]'::jsonb,
        true, 0, ${`price_test_${suffix}`}
      ) RETURNING id
    `);
    planId = rows<{ id: string }>(plan)[0]!.id;
    const freePlan = await db.execute(sql`
      INSERT INTO plans (
        tenant_id, name, price_cents, billing_cadence, benefits,
        active, sort_order
      ) VALUES (
        ${tenantId}, 'Free plan', 0, 'monthly',
        '[{"key":"visit","type":"countable","quantity":2,"period":"month"}]'::jsonb,
        true, 1
      ) RETURNING id
    `);
    freePlanId = rows<{ id: string }>(freePlan)[0]!.id;

    const members = await db.execute(sql`
      INSERT INTO members (tenant_id, email, name)
      VALUES
        (${tenantId}, ${`checkout-${suffix}@example.test`}, 'Checkout member'),
        (${tenantId}, ${`recovery-${suffix}@example.test`}, 'Recovery member'),
        (${tenantId}, ${`free-${suffix}@example.test`}, 'Free member')
      RETURNING id, email
    `);
    const inserted = rows<{ id: string; email: string }>(members);
    memberId = inserted.find((row) => row.email.startsWith("checkout-"))!.id;
    recoveryMemberId = inserted.find((row) => row.email.startsWith("recovery-"))!.id;
    freeMemberId = inserted.find((row) => row.email.startsWith("free-"))!.id;
  });

  afterAll(async () => {
    await db.execute(sql`
      DELETE FROM webhook_events WHERE stripe_account_id = ${stripeAccountId}
    `);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
  });

  it("processes three copies of one checkout event exactly once", async () => {
    const start = Math.floor(Date.now() / 1000);
    const end = start + 30 * 24 * 60 * 60;
    const subscriptionId = `sub_checkout_${suffix}`;
    subscriptions.set(subscriptionId, subscription(subscriptionId, memberId, start, end));
    const checkoutEvent = event(
      `evt_checkout_${suffix}`,
      "checkout.session.completed",
      { id: `cs_${suffix}`, object: "checkout.session", subscription: subscriptionId },
    );

    const results = [
      await processStripeEvent(checkoutEvent, fakeStripe),
      await processStripeEvent(checkoutEvent, fakeStripe),
      await processStripeEvent(checkoutEvent, fakeStripe),
    ];
    const counts = await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM memberships
          WHERE external_subscription_id = ${subscriptionId}) AS memberships,
        (SELECT count(*)::int FROM entitlements e
          JOIN memberships m ON m.id = e.membership_id
          WHERE m.external_subscription_id = ${subscriptionId}) AS entitlements,
        (SELECT count(*)::int FROM webhook_events
          WHERE id = ${checkoutEvent.id}) AS events
    `);
    const actual = rows<{
      memberships: number;
      entitlements: number;
      events: number;
    }>(counts)[0]!;
    console.log({ webhookReplay: { results, ...actual } });

    expect(results).toEqual(["processed", "duplicate", "duplicate"]);
    expect(actual).toEqual({ memberships: 1, entitlements: 1, events: 1 });
  });

  it("activates a free plan without Stripe and issues entitlements once", async () => {
    const first = await createFreeSubscription(tenantId, freeMemberId, freePlanId);
    const second = await createFreeSubscription(tenantId, freeMemberId, freePlanId);
    const counts = await db.execute(sql`
      SELECT
        count(DISTINCT m.id)::int AS memberships,
        count(DISTINCT e.id)::int AS entitlements,
        min(m.payment_source::text) AS payment_source,
        min((e.balances->'visit'->>'remaining')::int) AS remaining
      FROM memberships m
      LEFT JOIN entitlements e
        ON e.membership_id = m.id AND e.tenant_id = m.tenant_id
      WHERE m.tenant_id = ${tenantId}
        AND m.member_id = ${freeMemberId}
        AND m.plan_id = ${freePlanId}
    `);
    const actual = rows<{
      memberships: number;
      entitlements: number;
      payment_source: string;
      remaining: number;
    }>(counts)[0]!;
    console.log({ freeSubscription: actual });

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(actual).toEqual({
      memberships: 1,
      entitlements: 1,
      payment_source: "comp",
      remaining: 2,
    });
  });

  it("recovers a missing membership from the first invoice.paid", async () => {
    const start = Math.floor(Date.now() / 1000);
    const end = start + 30 * 24 * 60 * 60;
    const subscriptionId = `sub_recovery_${suffix}`;
    subscriptions.set(
      subscriptionId,
      subscription(subscriptionId, recoveryMemberId, start, end),
    );
    const invoiceEvent = event(
      `evt_invoice_${suffix}`,
      "invoice.paid",
      {
        id: `in_${suffix}`,
        object: "invoice",
        subscription: subscriptionId,
        lines: {
          object: "list",
          data: [{ period: { start, end } }],
          has_more: false,
          url: `/v1/invoices/in_${suffix}/lines`,
        },
      },
    );

    const result = await processStripeEvent(invoiceEvent, fakeStripe);
    const counts = await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM memberships
          WHERE external_subscription_id = ${subscriptionId}) AS memberships,
        (SELECT count(*)::int FROM entitlements e
          JOIN memberships m ON m.id = e.membership_id
          WHERE m.external_subscription_id = ${subscriptionId}) AS entitlements
    `);
    const actual = rows<{ memberships: number; entitlements: number }>(counts)[0]!;
    console.log({ missingCheckoutRecovery: { result, ...actual } });

    expect(result).toBe("processed");
    expect(actual).toEqual({ memberships: 1, entitlements: 1 });
  });

  it("does not let an older checkout reactivate a newer cancellation", async () => {
    const subscriptionId = `sub_recovery_${suffix}`;
    const recoveredSubscription = subscriptions.get(subscriptionId)!;
    const now = Math.floor(Date.now() / 1000);
    const deletion = event(
      `evt_deleted_${suffix}`,
      "customer.subscription.deleted",
      recoveredSubscription,
      now + 60,
    );
    const staleCheckout = event(
      `evt_stale_checkout_${suffix}`,
      "checkout.session.completed",
      {
        id: `cs_stale_${suffix}`,
        object: "checkout.session",
        subscription: subscriptionId,
      },
      now,
    );

    await processStripeEvent(deletion, fakeStripe);
    await processStripeEvent(staleCheckout, fakeStripe);
    const result = await db.execute(sql`
      SELECT status FROM memberships
      WHERE external_subscription_id = ${subscriptionId}
    `);
    const status = rows<{ status: string }>(result)[0]!.status;
    console.log({ outOfOrderEvents: { finalStatus: status } });
    expect(status).toBe("canceled");
  });

  it("keeps a mid-period cancellation active through current_period_end", async () => {
    updateSubscription.mockClear();
    const before = await db.execute(sql`
      SELECT status, current_period_end
      FROM memberships
      WHERE tenant_id = ${tenantId} AND member_id = ${memberId}
      LIMIT 1
    `);
    const original = rows<{ status: string; current_period_end: Date }>(before)[0]!;

    const result = await cancelSubscriptionAtPeriodEnd(
      tenantId,
      memberId,
      fakeStripe,
    );
    const after = await db.execute(sql`
      SELECT status, current_period_end
      FROM memberships
      WHERE id = ${result.membershipId}
    `);
    const retained = rows<{ status: string; current_period_end: Date }>(after)[0]!;
    const actual = {
      stripeCancelAtPeriodEnd:
        updateSubscription.mock.calls[0]?.[1]?.cancel_at_period_end,
      status: retained.status,
      currentPeriodUnchanged:
        new Date(retained.current_period_end).getTime() ===
        new Date(original.current_period_end).getTime(),
    };
    console.log({ midPeriodCancellation: actual });

    expect(actual).toEqual({
      stripeCancelAtPeriodEnd: true,
      status: "active",
      currentPeriodUnchanged: true,
    });
  });
});