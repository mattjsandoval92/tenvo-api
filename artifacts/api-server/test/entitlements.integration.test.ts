import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { redeem } from "../src/server/services/entitlements";

const suffix = randomUUID();
let tenantId = "";
let locationId = "";

const rows = <T>(result: { rows: unknown[] }) => result.rows as T[];

async function membership(benefits: unknown): Promise<string> {
  const member = await db.execute(sql`
    INSERT INTO members (tenant_id, email, name) VALUES (${tenantId}, ${`${randomUUID()}@example.test`}, 'Test member')
    RETURNING id
  `);
  const plan = await db.execute(sql`
    INSERT INTO plans (tenant_id, name, price_cents, billing_cadence, benefits, active, sort_order)
    VALUES (${tenantId}, 'Test plan', 1000, 'monthly', ${JSON.stringify(benefits)}::jsonb, true, 0)
    RETURNING id
  `);
  const start = new Date(Date.now() - 60_000);
  const end = new Date(Date.now() + 28 * 24 * 60 * 60 * 1000);
  const result = await db.execute(sql`
    INSERT INTO memberships (
      tenant_id, member_id, plan_id, status, payment_source, current_period_start, current_period_end, consecutive_periods
    ) VALUES (
      ${tenantId}, ${rows<{ id: string }>(member)[0]!.id}, ${rows<{ id: string }>(plan)[0]!.id},
      'active', 'comp', ${start}, ${end}, 1
    ) RETURNING id
  `);
  return rows<{ id: string }>(result)[0]!.id;
}

describe("entitlement redemption transactions", () => {
  beforeAll(async () => {
    const tenant = await db.execute(sql`
      INSERT INTO tenants (slug, name) VALUES (${`entitlements-${suffix}`}, 'Entitlement tests') RETURNING id
    `);
    tenantId = rows<{ id: string }>(tenant)[0]!.id;
    const location = await db.execute(sql`
      INSERT INTO locations (tenant_id, name, kind) VALUES (${tenantId}, 'Test location', 'fixed') RETURNING id
    `);
    locationId = rows<{ id: string }>(location)[0]!.id;
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
  });

  it("allows one of twenty concurrent redemptions against a balance of one", async () => {
    const membershipId = await membership([{ key: "visit", type: "countable", quantity: 1, period: "monthly" }]);
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => redeem(tenantId, {
      membershipId, benefitKey: "visit", quantity: 1, locationId,
      idempotencyKey: `${suffix}-concurrent-${index}`,
    })));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok && result.reason === "no_balance")).toHaveLength(19);
  });

  it("returns the original redemption for a duplicate idempotency key", async () => {
    const membershipId = await membership([{ key: "visit", type: "countable", quantity: 2, period: "monthly" }]);
    const input = { membershipId, benefitKey: "visit", quantity: 1, locationId, idempotencyKey: `${suffix}-duplicate` };
    const first = await redeem(tenantId, input);
    const second = await redeem(tenantId, input);
    expect(first.ok && second.ok).toBe(true);
    const count = await db.execute(sql`
      SELECT count(*)::int AS count FROM redemptions
      WHERE tenant_id = ${tenantId} AND idempotency_key = ${input.idempotencyKey}
    `);
    expect(rows<{ count: number }>(count)[0]!.count).toBe(1);
  });

  it("enforces a weekly cap before the monthly balance is exhausted", async () => {
    const membershipId = await membership([
      { key: "visit", type: "countable", quantity: 4, period: "monthly", windowCap: 1, windowPeriod: "week" },
    ]);
    const first = await redeem(tenantId, {
      membershipId, benefitKey: "visit", quantity: 1, locationId, idempotencyKey: `${suffix}-weekly-1`,
    });
    const second = await redeem(tenantId, {
      membershipId, benefitKey: "visit", quantity: 1, locationId, idempotencyKey: `${suffix}-weekly-2`,
    });
    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, reason: "window_cap" });
    const balance = await db.execute(sql`
      SELECT balances FROM entitlements WHERE tenant_id = ${tenantId} AND membership_id = ${membershipId}
    `);
    expect((rows<{ balances: { visit: { remaining: number } } }>(balance)[0]!.balances).visit.remaining).toBe(3);
  });

  it("always records the required redemption location", async () => {
    const missingLocations = await db.execute(sql`
      SELECT count(*)::int AS count FROM redemptions WHERE tenant_id = ${tenantId} AND location_id IS NULL
    `);
    expect(rows<{ count: number }>(missingLocations)[0]!.count).toBe(0);
  });
});