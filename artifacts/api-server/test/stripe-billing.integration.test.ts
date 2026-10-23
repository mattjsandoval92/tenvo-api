import Stripe from "stripe";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  createFreeSubscription,
  processStripeEvent,
  type StripeBillingClient,
} from "../src/server/services/stripe-billing";

const databaseOptIn = process.env.STRIPE_BILLING_TEST_DATABASE === "true";
const suffix = randomUUID();
const clubAccount = `acct_test_club_${suffix}`;
const collisionAccount = `acct_test_collision_${suffix}`;
const loyaltyAccount = `acct_test_loyalty_${suffix}`;
const clubSubscriptionId = `sub_club_${suffix}`;
const loyaltySubscriptionId = `sub_loyalty_${suffix}`;
const collisionSubscriptionId = `sub_collision_${suffix}`;
let clubTenantId = "";
let clubPlanId = "";
let clubMemberId = "";
let secondClubMemberId = "";
let collisionTenantId = "";
let collisionPlanId = "";
let collisionMemberId = "";
let loyaltyTenantId = "";
let loyaltyPlanId = "";
let loyaltyMemberId = "";
let freePlanId = "";
let freeMemberId = "";
const eventIds: string[] = [];
const now = Math.floor(Date.now() / 1000);
const initialStart = now;
const initialEnd = now + 30 * 24 * 60 * 60;
const renewalEnd = initialEnd + 30 * 24 * 60 * 60;
const thirdEnd = renewalEnd + 30 * 24 * 60 * 60;

const subscriptionByAccount = new Map<string, Stripe.Subscription>();
const keyFor = (account: string, subscriptionId: string) => `${account}:${subscriptionId}`;
const fakeStripe = {
  accounts: { create: vi.fn(), retrieve: vi.fn() },
  accountLinks: { create: vi.fn() },
  checkout: { sessions: { create: vi.fn() } },
  prices: {
    retrieve: vi.fn(async (_id: string, _params: unknown, options: { stripeAccount: string }) => {
      return {
        id: "price_connected_monthly",
        active: true,
        currency: "usd",
        unit_amount: 2500,
        recurring: { interval: "month", interval_count: 1 },
        metadata: { connectedAccount: options.stripeAccount },
      };
    }),
  },
  subscriptions: {
    retrieve: vi.fn(
      async (_id: string, _params: unknown, options: { stripeAccount: string }) => {
        const found = subscriptionByAccount.get(
          keyFor(options.stripeAccount, _id),
        );
        if (!found) throw new Error(`No mocked subscription for ${options.stripeAccount}/${_id}`);
        return found;
      },
    ),
    update: vi.fn(),
  },
} as unknown as StripeBillingClient;

const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];

function makeSubscription(
  id: string,
  tenantId: string,
  memberId: string,
  planId: string,
  start: number,
  end: number,
  status: Stripe.Subscription.Status = "active",
): Stripe.Subscription {
  return {
    id,
    object: "subscription",
    status,
    cancel_at_period_end: false,
    metadata: { tenantId, memberId, planId },
    items: {
      object: "list",
      data: [
        {
          id: `si_${id}`,
          object: "subscription_item",
          current_period_start: start,
          current_period_end: end,
          price: {
            id: "price_connected_monthly",
            active: true,
            currency: "usd",
            unit_amount: 2500,
            recurring: { interval: "month", interval_count: 1 },
          },
        },
      ],
      has_more: false,
      url: `/v1/subscription_items?subscription=${id}`,
    },
  } as unknown as Stripe.Subscription;
}

function makeEvent(
  id: string,
  type: Stripe.Event.Type,
  stripeAccountId: string,
  object: object,
  created: number,
): Stripe.Event {
  eventIds.push(id);
  return {
    id,
    object: "event",
    account: stripeAccountId,
    api_version: "2026-08-26.dahlia",
    created,
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type,
  } as Stripe.Event;
}

function invoice(
  id: string,
  subscriptionId: string,
  start: number,
  end: number,
  paid = true,
): Stripe.Invoice {
  return {
    id,
    object: "invoice",
    parent: {
      type: "subscription_details",
      subscription_details: { subscription: { id: subscriptionId } },
    },
    status: paid ? "paid" : "open",
    paid,
    amount_paid: paid ? 2500 : 0,
    currency: "usd",
    lines: {
      object: "list",
      data: [
        {
          id: `il_${id}`,
          object: "line_item",
          pricing: {
            type: "price_details",
            price_details: { price: { id: "price_connected_monthly" } },
          },
          period: { start, end },
        },
      ],
      has_more: false,
      url: `/v1/invoices/${id}/lines`,
    },
  } as unknown as Stripe.Invoice;
}

async function createTenant(
  slug: string,
  account: string,
  mode: "loyalty" | "club",
): Promise<string> {
  const result = await db.execute(sql`
    INSERT INTO tenants (
      slug, name, operating_mode, stripe_account_id, stripe_onboarding_complete
    ) VALUES (
      ${`${slug}-${suffix}`}, ${slug}, ${mode}, ${account}, true
    )
    RETURNING id
  `);
  return rows<{ id: string }>(result)[0]!.id;
}

async function createPlan(
  tenantId: string,
  name: string,
  program: "loyalty" | "club",
  stripePriceId: string | null,
): Promise<string> {
  const result = await db.execute(sql`
    INSERT INTO plans (
      tenant_id, name, price_cents, billing_cadence, program,
      benefits, active, sort_order, stripe_price_id
    ) VALUES (
      ${tenantId}, ${name}, ${stripePriceId ? 2500 : 0}, 'monthly', ${program},
      '[{"key":"visit","type":"countable","quantity":2,"period":"monthly"}]'::jsonb,
      true, 0, ${stripePriceId}
    )
    RETURNING id
  `);
  return rows<{ id: string }>(result)[0]!.id;
}

async function createMember(tenantId: string, email: string): Promise<string> {
  const result = await db.execute(sql`
    INSERT INTO members (tenant_id, email, name)
    VALUES (${tenantId}, ${`${email}-${suffix}@example.test`}, ${email})
    RETURNING id
  `);
  return rows<{ id: string }>(result)[0]!.id;
}

describe.skipIf(!databaseOptIn)("Stripe Connect billing database lifecycle", () => {
  beforeAll(async () => {
    clubTenantId = await createTenant("stripe-club", clubAccount, "club");
    clubPlanId = await createPlan(clubTenantId, "Club", "club", "price_connected_monthly");
    clubMemberId = await createMember(clubTenantId, "club-member");
    secondClubMemberId = await createMember(clubTenantId, "second-club-member");

    collisionTenantId = await createTenant(
      "stripe-club-collision",
      collisionAccount,
      "club",
    );
    collisionPlanId = await createPlan(
      collisionTenantId,
      "Collision club",
      "club",
      "price_connected_monthly",
    );
    collisionMemberId = await createMember(collisionTenantId, "collision-member");

    loyaltyTenantId = await createTenant(
      "stripe-loyalty",
      loyaltyAccount,
      "loyalty",
    );
    loyaltyPlanId = await createPlan(
      loyaltyTenantId,
      "Loyalty paid",
      "loyalty",
      "price_connected_monthly",
    );
    loyaltyMemberId = await createMember(loyaltyTenantId, "loyalty-member");
    freePlanId = await createPlan(loyaltyTenantId, "Loyalty free", "loyalty", null);
    freeMemberId = await createMember(loyaltyTenantId, "loyalty-free-member");
  });

  afterAll(async () => {
    if (eventIds.length) {
      await db.execute(sql`DELETE FROM webhook_events WHERE id LIKE ${`%${suffix}`}`);
    }
    for (const tenantId of [clubTenantId, collisionTenantId, loyaltyTenantId]) {
      if (tenantId) await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
    }
  });

  it("keeps checkout pending until paid invoice, handles failure, renewal, cancellation, and replay safely", async () => {
    subscriptionByAccount.set(
      keyFor(clubAccount, clubSubscriptionId),
      makeSubscription(
        clubSubscriptionId,
        clubTenantId,
        clubMemberId,
        clubPlanId,
        initialStart,
        initialEnd,
      ),
    );
    const pendingCheckout = makeEvent(
      `evt_pending_${suffix}`,
      "checkout.session.completed",
      clubAccount,
      {
        id: `cs_${suffix}`,
        object: "checkout.session",
        subscription: clubSubscriptionId,
        payment_status: "unpaid",
      },
      now + 10,
    );
    expect(await processStripeEvent(pendingCheckout, fakeStripe)).toBe("processed");
    const pendingCount = await db.execute(sql`
      SELECT count(*)::int AS count FROM memberships
      WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ count: number }>(pendingCount)[0]!.count).toBe(0);
    await processStripeEvent(
      makeEvent(
        `evt_async_payment_session_${suffix}`,
        "checkout.session.async_payment_succeeded",
        clubAccount,
        {
          id: `cs_async_${suffix}`,
          object: "checkout.session",
          subscription: clubSubscriptionId,
        },
        now + 15,
      ),
      fakeStripe,
    );
    const stillPending = await db.execute(sql`
      SELECT count(*)::int AS count FROM memberships
      WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ count: number }>(stillPending)[0]!.count).toBe(0);

    const firstInvoice = makeEvent(
      `evt_paid_initial_${suffix}`,
      "invoice.paid",
      clubAccount,
      invoice(`in_initial_${suffix}`, clubSubscriptionId, initialStart, initialEnd),
      now + 20,
    );
    expect(await processStripeEvent(firstInvoice, fakeStripe)).toBe("processed");
    expect(await processStripeEvent(firstInvoice, fakeStripe)).toBe("duplicate");

    const initial = await db.execute(sql`
      SELECT status, current_period_end, cancel_at_period_end, stripe_account_id
      FROM memberships WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{
      status: string;
      current_period_end: Date;
      cancel_at_period_end: boolean;
      stripe_account_id: string;
    }>(initial)[0]).toMatchObject({
      status: "active",
      cancel_at_period_end: false,
      stripe_account_id: clubAccount,
    });
    const firstEntitlements = await db.execute(sql`
      SELECT count(*)::int AS count FROM entitlements e
      JOIN memberships m ON m.id = e.membership_id
      WHERE m.external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ count: number }>(firstEntitlements)[0]!.count).toBe(0);

    const pastDueSubscription = makeSubscription(
      clubSubscriptionId,
      clubTenantId,
      clubMemberId,
      clubPlanId,
      initialStart,
      initialEnd,
      "past_due",
    );
    subscriptionByAccount.set(keyFor(clubAccount, clubSubscriptionId), pastDueSubscription);
    const failed = makeEvent(
      `evt_failed_${suffix}`,
      "invoice.payment_failed",
      clubAccount,
      invoice(`in_failed_${suffix}`, clubSubscriptionId, initialStart, initialEnd, false),
      now + 30,
    );
    await processStripeEvent(failed, fakeStripe);

    const statusAfterFailure = await db.execute(sql`
      SELECT status FROM memberships WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ status: string }>(statusAfterFailure)[0]!.status).toBe("past_due");

    const unverifiedActive = makeEvent(
      `evt_unverified_active_${suffix}`,
      "customer.subscription.updated",
      clubAccount,
      makeSubscription(
        clubSubscriptionId,
        clubTenantId,
        clubMemberId,
        clubPlanId,
        initialStart,
        renewalEnd,
        "active",
      ),
      now + 50,
    );
    await processStripeEvent(unverifiedActive, fakeStripe);
    const remainsPastDue = await db.execute(sql`
      SELECT status, current_period_end FROM memberships
      WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ status: string; current_period_end: Date }>(remainsPastDue)[0]).toMatchObject({
      status: "past_due",
    });
    expect(new Date(rows<{ current_period_end: Date }>(remainsPastDue)[0]!.current_period_end).getTime())
      .toBe(initialEnd * 1000);

    const renewedSubscription = makeSubscription(
      clubSubscriptionId,
      clubTenantId,
      clubMemberId,
      clubPlanId,
      initialEnd,
      renewalEnd,
    );
    subscriptionByAccount.set(keyFor(clubAccount, clubSubscriptionId), renewedSubscription);
    const renewal = makeEvent(
      `evt_renewal_${suffix}`,
      "invoice.paid",
      clubAccount,
      invoice(`in_renewal_${suffix}`, clubSubscriptionId, initialEnd, renewalEnd),
      now + 45,
    );
    await processStripeEvent(renewal, fakeStripe);
    const renewed = await db.execute(sql`
      SELECT status, current_period_end, consecutive_periods
      FROM memberships WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ status: string; current_period_end: Date; consecutive_periods: number }>(renewed)[0])
      .toMatchObject({ status: "active", consecutive_periods: 2 });
    expect(new Date(rows<{ current_period_end: Date }>(renewed)[0]!.current_period_end).getTime())
      .toBe(renewalEnd * 1000);

    await processStripeEvent(
      makeEvent(
        `evt_late_older_period_${suffix}`,
        "invoice.paid",
        clubAccount,
        invoice(`in_late_older_period_${suffix}`, clubSubscriptionId, initialStart, initialEnd),
        now + 55,
      ),
      fakeStripe,
    );
    const doesNotRegress = await db.execute(sql`
      SELECT current_period_end FROM memberships
      WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(new Date(rows<{ current_period_end: Date }>(doesNotRegress)[0]!.current_period_end).getTime())
      .toBe(renewalEnd * 1000);

    const newerFailureSubscription = makeSubscription(
      clubSubscriptionId,
      clubTenantId,
      clubMemberId,
      clubPlanId,
      renewalEnd,
      thirdEnd,
      "past_due",
    );
    subscriptionByAccount.set(
      keyFor(clubAccount, clubSubscriptionId),
      newerFailureSubscription,
    );
    await processStripeEvent(
      makeEvent(
        `evt_newer_failed_${suffix}`,
        "invoice.payment_failed",
        clubAccount,
        invoice(`in_newer_failed_${suffix}`, clubSubscriptionId, renewalEnd, thirdEnd, false),
        now + 70,
      ),
      fakeStripe,
    );
    subscriptionByAccount.set(
      keyFor(clubAccount, clubSubscriptionId),
      makeSubscription(
        clubSubscriptionId,
        clubTenantId,
        clubMemberId,
        clubPlanId,
        renewalEnd,
        thirdEnd,
      ),
    );
    await processStripeEvent(
      makeEvent(
        `evt_paid_before_newer_failure_${suffix}`,
        "invoice.paid",
        clubAccount,
        invoice(
          `in_paid_before_newer_failure_${suffix}`,
          clubSubscriptionId,
          renewalEnd,
          thirdEnd,
        ),
        now + 69,
      ),
      fakeStripe,
    );
    const remainsPastDueAfterNewerFailure = await db.execute(sql`
      SELECT status, current_period_end FROM memberships
      WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ status: string; current_period_end: Date }>(
      remainsPastDueAfterNewerFailure,
    )[0]).toMatchObject({ status: "past_due" });
    expect(
      new Date(
        rows<{ current_period_end: Date }>(remainsPastDueAfterNewerFailure)[0]!
          .current_period_end,
      ).getTime(),
    ).toBe(renewalEnd * 1000);

    await processStripeEvent(
      makeEvent(
        `evt_equal_second_paid_recovery_${suffix}`,
        "invoice.paid",
        clubAccount,
        invoice(
          `in_equal_second_paid_recovery_${suffix}`,
          clubSubscriptionId,
          renewalEnd,
          thirdEnd,
        ),
        now + 70,
      ),
      fakeStripe,
    );
    subscriptionByAccount.set(
      keyFor(clubAccount, clubSubscriptionId),
      newerFailureSubscription,
    );
    await processStripeEvent(
      makeEvent(
        `evt_equal_second_failure_after_paid_${suffix}`,
        "invoice.payment_failed",
        clubAccount,
        invoice(
          `in_equal_second_failure_after_paid_${suffix}`,
          clubSubscriptionId,
          renewalEnd,
          thirdEnd,
          false,
        ),
        now + 70,
      ),
      fakeStripe,
    );
    const equalSecondRecovery = await db.execute(sql`
      SELECT status, current_period_end FROM memberships
      WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ status: string; current_period_end: Date }>(equalSecondRecovery)[0])
      .toMatchObject({ status: "active" });
    expect(
      new Date(rows<{ current_period_end: Date }>(equalSecondRecovery)[0]!.current_period_end)
        .getTime(),
    ).toBe(thirdEnd * 1000);

    const scheduledSubscription = {
      ...renewedSubscription,
      cancel_at_period_end: true,
    } as Stripe.Subscription;
    const scheduledCancel = makeEvent(
      `evt_scheduled_cancel_${suffix}`,
      "customer.subscription.updated",
      clubAccount,
      scheduledSubscription,
      now + 75,
    );
    await processStripeEvent(scheduledCancel, fakeStripe);
    const scheduled = await db.execute(sql`
      SELECT status, cancel_at_period_end, current_period_end
      FROM memberships WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ status: string; cancel_at_period_end: boolean }>(scheduled)[0])
      .toMatchObject({ status: "active", cancel_at_period_end: true });

    const canceledSubscription = {
      ...scheduledSubscription,
      status: "canceled",
      cancel_at_period_end: false,
    } as Stripe.Subscription;
    const deleted = makeEvent(
      `evt_deleted_${suffix}`,
      "customer.subscription.deleted",
      clubAccount,
      canceledSubscription,
      now + 80,
    );
    await processStripeEvent(deleted, fakeStripe);
    subscriptionByAccount.set(
      keyFor(clubAccount, clubSubscriptionId),
      makeSubscription(
        clubSubscriptionId,
        clubTenantId,
        clubMemberId,
        clubPlanId,
        renewalEnd,
        thirdEnd,
      ),
    );
    const stalePaid = makeEvent(
      `evt_stale_paid_${suffix}`,
      "invoice.paid",
      clubAccount,
        invoice(`in_stale_${suffix}`, clubSubscriptionId, renewalEnd, thirdEnd),
        now + 79,
    );
    await processStripeEvent(stalePaid, fakeStripe);
    const final = await db.execute(sql`
      SELECT status FROM memberships WHERE external_subscription_id = ${clubSubscriptionId}
    `);
    expect(rows<{ status: string }>(final)[0]!.status).toBe("canceled");
  });

  it("rejects metadata rebinding and account/tenant mismatches without activating", async () => {
    const subscriptionId = `sub_binding_${suffix}`;
    const initial = makeSubscription(
      subscriptionId,
      clubTenantId,
      clubMemberId,
      clubPlanId,
      initialStart,
      initialEnd,
    );
    subscriptionByAccount.set(keyFor(clubAccount, subscriptionId), initial);
    await processStripeEvent(
      makeEvent(
        `evt_binding_paid_${suffix}`,
        "invoice.paid",
        clubAccount,
        invoice(`in_binding_${suffix}`, subscriptionId, initialStart, initialEnd),
        now + 100,
      ),
      fakeStripe,
    );

    subscriptionByAccount.set(
      keyFor(clubAccount, subscriptionId),
      {
        ...initial,
        metadata: {
          tenantId: clubTenantId,
          memberId: secondClubMemberId,
          planId: clubPlanId,
        },
      } as Stripe.Subscription,
    );
    await expect(
      processStripeEvent(
        makeEvent(
          `evt_rebind_${suffix}`,
          "customer.subscription.updated",
          clubAccount,
          subscriptionByAccount.get(keyFor(clubAccount, subscriptionId))!,
          now + 110,
        ),
        fakeStripe,
      ),
    ).rejects.toThrow(/rebind/);

    const wrongAccountSub = makeSubscription(
      `sub_wrong_account_${suffix}`,
      clubTenantId,
      clubMemberId,
      clubPlanId,
      initialStart,
      initialEnd,
    );
    subscriptionByAccount.set(keyFor("acct_test_wrong", wrongAccountSub.id), wrongAccountSub);
    await expect(
      processStripeEvent(
        makeEvent(
          `evt_wrong_account_${suffix}`,
          "invoice.paid",
          "acct_test_wrong",
          invoice(`in_wrong_account_${suffix}`, wrongAccountSub.id, initialStart, initialEnd),
          now + 120,
        ),
        fakeStripe,
      ),
    ).rejects.toThrow(/connected account is not mapped to exactly one Tenvo tenant/);
  });

  it("does not accept an invoice whose paid amount differs from the plan price", async () => {
    const subscriptionId = `sub_wrong_amount_${suffix}`;
    subscriptionByAccount.set(
      keyFor(clubAccount, subscriptionId),
      makeSubscription(
        subscriptionId,
        clubTenantId,
        clubMemberId,
        clubPlanId,
        initialStart,
        initialEnd,
      ),
    );
    const wrongAmountInvoice = {
      ...invoice(`in_wrong_amount_${suffix}`, subscriptionId, initialStart, initialEnd),
      amount_paid: 2499,
    } as Stripe.Invoice;
    await expect(
      processStripeEvent(
        makeEvent(
          `evt_wrong_amount_${suffix}`,
          "invoice.paid",
          clubAccount,
          wrongAmountInvoice,
          now + 122,
        ),
        fakeStripe,
      ),
    ).rejects.toThrow(/amount or currency/);
    const count = await db.execute(sql`
      SELECT count(*)::int AS count FROM memberships
      WHERE external_subscription_id = ${subscriptionId}
    `);
    expect(rows<{ count: number }>(count)[0]!.count).toBe(0);

    const currencySubscriptionId = `sub_wrong_currency_${suffix}`;
    subscriptionByAccount.set(
      keyFor(clubAccount, currencySubscriptionId),
      makeSubscription(
        currencySubscriptionId,
        clubTenantId,
        clubMemberId,
        clubPlanId,
        initialStart,
        initialEnd,
      ),
    );
    const wrongCurrencyInvoice = {
      ...invoice(
        `in_wrong_currency_${suffix}`,
        currencySubscriptionId,
        initialStart,
        initialEnd,
      ),
      currency: "eur",
    } as Stripe.Invoice;
    await expect(
      processStripeEvent(
        makeEvent(
          `evt_wrong_currency_${suffix}`,
          "invoice.paid",
          clubAccount,
          wrongCurrencyInvoice,
          now + 123,
        ),
        fakeStripe,
      ),
    ).rejects.toThrow(/amount or currency/);
    const wrongCurrencyCount = await db.execute(sql`
      SELECT count(*)::int AS count FROM memberships
      WHERE external_subscription_id = ${currencySubscriptionId}
    `);
    expect(rows<{ count: number }>(wrongCurrencyCount)[0]!.count).toBe(0);
  });

  it("does not grant a Club plan loyalty entitlements after an operating-mode change", async () => {
    const subscriptionId = `sub_club_mode_change_${suffix}`;
    await db.execute(sql`
      UPDATE tenants SET operating_mode = 'loyalty' WHERE id = ${clubTenantId}
    `);
    const changedModeSubscription = makeSubscription(
      subscriptionId,
      clubTenantId,
      clubMemberId,
      clubPlanId,
      initialStart,
      initialEnd,
    );
    subscriptionByAccount.set(keyFor(clubAccount, subscriptionId), changedModeSubscription);
    await expect(
      processStripeEvent(
        makeEvent(
          `evt_club_mode_change_${suffix}`,
          "invoice.paid",
          clubAccount,
          invoice(`in_club_mode_change_${suffix}`, subscriptionId, initialStart, initialEnd),
          now + 125,
        ),
        fakeStripe,
      ),
    ).rejects.toThrow(/active program/);
    await db.execute(sql`
      UPDATE tenants SET operating_mode = 'club' WHERE id = ${clubTenantId}
    `);
    const clubMembership = await db.execute(sql`
      SELECT count(*)::int AS count FROM memberships
      WHERE external_subscription_id = ${subscriptionId}
    `);
    const clubEntitlements = await db.execute(sql`
      SELECT count(*)::int AS count FROM entitlements e
      JOIN memberships m ON m.id = e.membership_id
      WHERE m.tenant_id = ${clubTenantId}
    `);
    expect(rows<{ count: number }>(clubMembership)[0]!.count).toBe(0);
    expect(rows<{ count: number }>(clubEntitlements)[0]!.count).toBe(0);
  });

  it("continues existing subscription lifecycle after the tenant changes enrollment mode", async () => {
    const memberId = await createMember(loyaltyTenantId, "legacy-loyalty-member");
    const subscriptionId = `sub_legacy_mode_${suffix}`;
    const initialSubscription = makeSubscription(
      subscriptionId,
      loyaltyTenantId,
      memberId,
      loyaltyPlanId,
      initialStart,
      initialEnd,
    );
    subscriptionByAccount.set(
      keyFor(loyaltyAccount, subscriptionId),
      initialSubscription,
    );
    await processStripeEvent(
      makeEvent(
        `evt_legacy_mode_initial_${suffix}`,
        "invoice.paid",
        loyaltyAccount,
        invoice(`in_legacy_mode_initial_${suffix}`, subscriptionId, initialStart, initialEnd),
        now + 130,
      ),
      fakeStripe,
    );
    await db.execute(sql`
      UPDATE tenants SET operating_mode = 'club' WHERE id = ${loyaltyTenantId}
    `);

    await processStripeEvent(
      makeEvent(
        `evt_legacy_mode_active_update_${suffix}`,
        "customer.subscription.updated",
        loyaltyAccount,
        makeSubscription(
          subscriptionId,
          loyaltyTenantId,
          memberId,
          loyaltyPlanId,
          initialEnd,
          renewalEnd,
        ),
        now + 150,
      ),
      fakeStripe,
    );
    subscriptionByAccount.set(
      keyFor(loyaltyAccount, subscriptionId),
      makeSubscription(
        subscriptionId,
        loyaltyTenantId,
        memberId,
        loyaltyPlanId,
        initialEnd,
        renewalEnd,
      ),
    );
    await processStripeEvent(
      makeEvent(
        `evt_legacy_mode_renewal_${suffix}`,
        "invoice.paid",
        loyaltyAccount,
        invoice(`in_legacy_mode_renewal_${suffix}`, subscriptionId, initialEnd, renewalEnd),
        now + 145,
      ),
      fakeStripe,
    );

    const pastDueSubscription = makeSubscription(
      subscriptionId,
      loyaltyTenantId,
      memberId,
      loyaltyPlanId,
      initialEnd,
      renewalEnd,
      "past_due",
    );
    subscriptionByAccount.set(keyFor(loyaltyAccount, subscriptionId), pastDueSubscription);
    await processStripeEvent(
      makeEvent(
        `evt_legacy_mode_failed_${suffix}`,
        "invoice.payment_failed",
        loyaltyAccount,
        invoice(`in_legacy_mode_failed_${suffix}`, subscriptionId, initialEnd, renewalEnd, false),
        now + 160,
      ),
      fakeStripe,
    );
    const failedMembership = await db.execute(sql`
      SELECT status, current_period_end FROM memberships
      WHERE external_subscription_id = ${subscriptionId}
    `);
    expect(rows<{ status: string; current_period_end: Date }>(failedMembership)[0])
      .toMatchObject({ status: "past_due" });
    expect(
      new Date(rows<{ current_period_end: Date }>(failedMembership)[0]!.current_period_end)
        .getTime(),
    ).toBe(renewalEnd * 1000);

    await processStripeEvent(
      makeEvent(
        `evt_legacy_mode_deleted_${suffix}`,
        "customer.subscription.deleted",
        loyaltyAccount,
        {
          ...pastDueSubscription,
          status: "canceled",
        },
        now + 170,
      ),
      fakeStripe,
    );
    const membership = await db.execute(sql`
      SELECT status, current_period_end FROM memberships
      WHERE external_subscription_id = ${subscriptionId}
    `);
    expect(rows<{ status: string; current_period_end: Date }>(membership)[0])
      .toMatchObject({ status: "canceled" });
    expect(
      new Date(rows<{ current_period_end: Date }>(membership)[0]!.current_period_end)
        .getTime(),
    ).toBe(renewalEnd * 1000);
    const entitlementCount = await db.execute(sql`
      SELECT count(*)::int AS count FROM entitlements e
      JOIN memberships m ON m.id = e.membership_id
      WHERE m.external_subscription_id = ${subscriptionId}
    `);
    expect(rows<{ count: number }>(entitlementCount)[0]!.count).toBe(1);

    await db.execute(sql`
      UPDATE tenants SET operating_mode = 'loyalty' WHERE id = ${loyaltyTenantId}
    `);
  });

  it("keeps identical subscription IDs account-scoped and preserves loyalty entitlements", async () => {
    const firstCollisionSub = makeSubscription(
      collisionSubscriptionId,
      collisionTenantId,
      collisionMemberId,
      collisionPlanId,
      initialStart,
      initialEnd,
    );
    const secondCollisionId = await db.execute(sql`
      INSERT INTO members (tenant_id, email, name)
      VALUES (${collisionTenantId}, ${`collision-second-${suffix}@example.test`}, 'Second collision')
      RETURNING id
    `);
    const secondMemberId = rows<{ id: string }>(secondCollisionId)[0]!.id;
    const secondAccountSameId = makeSubscription(
      collisionSubscriptionId,
      collisionTenantId,
      secondMemberId,
      collisionPlanId,
      initialStart,
      initialEnd,
    );
    // Same subscription identifier under another connected account must never
    // re-use the first tenant's identity.
    subscriptionByAccount.set(keyFor(collisionAccount, collisionSubscriptionId), firstCollisionSub);
    subscriptionByAccount.set(keyFor(loyaltyAccount, collisionSubscriptionId), {
      ...secondAccountSameId,
      metadata: {
        tenantId: loyaltyTenantId,
        memberId: loyaltyMemberId,
        planId: loyaltyPlanId,
      },
    } as Stripe.Subscription);
    await processStripeEvent(
      makeEvent(
        `evt_collision_a_${suffix}`,
        "invoice.paid",
        collisionAccount,
        invoice(`in_collision_a_${suffix}`, collisionSubscriptionId, initialStart, initialEnd),
        now + 130,
      ),
      fakeStripe,
    );
    await processStripeEvent(
      makeEvent(
        `evt_collision_b_${suffix}`,
        "invoice.paid",
        loyaltyAccount,
        invoice(`in_collision_b_${suffix}`, collisionSubscriptionId, initialStart, initialEnd),
        now + 130,
      ),
      fakeStripe,
    );
    const collisionRows = await db.execute(sql`
      SELECT count(*)::int AS count FROM memberships
      WHERE external_subscription_id = ${collisionSubscriptionId}
    `);
    expect(rows<{ count: number }>(collisionRows)[0]!.count).toBe(2);

    subscriptionByAccount.set(
      keyFor(loyaltyAccount, loyaltySubscriptionId),
      makeSubscription(
        loyaltySubscriptionId,
        loyaltyTenantId,
        loyaltyMemberId,
        loyaltyPlanId,
        initialStart,
        initialEnd,
      ),
    );
    await processStripeEvent(
      makeEvent(
        `evt_paid_loyalty_${suffix}`,
        "invoice.paid",
        loyaltyAccount,
        invoice(`in_paid_loyalty_${suffix}`, loyaltySubscriptionId, initialStart, initialEnd),
        now + 140,
      ),
      fakeStripe,
    );
    const paidLoyaltyEntitlements = await db.execute(sql`
      SELECT count(*)::int AS count FROM entitlements e
      JOIN memberships m ON m.id = e.membership_id
      WHERE m.external_subscription_id = ${loyaltySubscriptionId}
    `);
    expect(rows<{ count: number }>(paidLoyaltyEntitlements)[0]!.count).toBe(1);

    const free = await createFreeSubscription(
      loyaltyTenantId,
      freeMemberId,
      freePlanId,
    );
    expect(free).not.toBeNull();
    const loyaltyEntitlement = await db.execute(sql`
      SELECT count(*)::int AS count FROM entitlements e
      JOIN memberships m ON m.id = e.membership_id
      WHERE m.tenant_id = ${loyaltyTenantId}
        AND m.member_id = ${freeMemberId}
    `);
    expect(rows<{ count: number }>(loyaltyEntitlement)[0]!.count).toBe(1);
  });
});