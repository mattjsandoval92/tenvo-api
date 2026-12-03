import { LEGACY_HAMMER_MODULES } from "../src/server/tenant-module-config";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  ClubTierTenantScopeError,
  hammerClubPlans,
  installHammerClubTiers,
} from "../src/server/services/club-tiers";

const databaseNameIsTestOnly = (() => {
  try {
    return /test/i.test(new URL(process.env.DATABASE_URL ?? "").pathname);
  } catch {
    return false;
  }
})();
const enabled =
  process.env.CLUB_TIER_TEST_DATABASE === "true" &&
  process.env.NODE_ENV !== "production" &&
  databaseNameIsTestOnly;
const suffix = randomUUID();
const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];

describe.skipIf(!enabled)("Hammer paid club tier installation", () => {
  let hammerTenantId = "";
  let otherTenantId = "";
  let legacyPlanId = "";
  let legacyMembershipId = "";
  let memberId = "";

  beforeAll(async () => {
    const hammer = await db.execute(sql`
      INSERT INTO tenants (slug, name, operating_mode, features)
      VALUES ('hammer-burger', ${`Hammer tier test ${suffix}`}, 'club', ${JSON.stringify({ modules: LEGACY_HAMMER_MODULES })}::jsonb)
      RETURNING id
    `);
    hammerTenantId = rows<{ id: string }>(hammer)[0]!.id;
    const other = await db.execute(sql`
      INSERT INTO tenants (slug, name, operating_mode)
      VALUES (${`other-tier-${suffix}`}, 'Other club tenant', 'club')
      RETURNING id
    `);
    otherTenantId = rows<{ id: string }>(other)[0]!.id;

    const member = await db.execute(sql`
      INSERT INTO members (tenant_id, name, email)
      VALUES (${hammerTenantId}, 'Legacy Mug Club member', ${`legacy-${suffix}@example.test`})
      RETURNING id
    `);
    memberId = rows<{ id: string }>(member)[0]!.id;
    const legacyPlan = await db.execute(sql`
      INSERT INTO plans (
        tenant_id, program, name, description, price_cents, billing_cadence, active
      )
      VALUES (
        ${hammerTenantId}, 'club', 'Mug Club', 'Existing complimentary Mug Club',
        0, 'monthly', true
      )
      RETURNING id
    `);
    legacyPlanId = rows<{ id: string }>(legacyPlan)[0]!.id;
    const legacyMembership = await db.execute(sql`
      INSERT INTO memberships (
        tenant_id, member_id, plan_id, status, payment_source,
        current_period_start, current_period_end
      )
      VALUES (
        ${hammerTenantId}, ${memberId}, ${legacyPlanId}, 'active', 'comp',
        now() - interval '1 day', now() + interval '30 days'
      )
      RETURNING id
    `);
    legacyMembershipId = rows<{ id: string }>(legacyMembership)[0]!.id;
  });

  afterAll(async () => {
    for (const tenantId of [hammerTenantId, otherTenantId].filter(Boolean)) {
      await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
    }
  });

  it("installs separate paid identifiers without changing the legacy free plan or membership", async () => {
    const original = await db.execute(sql`
      SELECT id, name, description, program, price_cents, billing_cadence,
        active, stripe_price_id
      FROM plans
      WHERE id = ${legacyPlanId} AND tenant_id = ${hammerTenantId}
    `);
    const originalPlan = rows<Record<string, unknown>>(original)[0];

    const first = await installHammerClubTiers(hammerTenantId);
    expect(first.created).toBe(true);
    expect(first.plans.map(({ name }) => name)).toEqual(
      hammerClubPlans.map(({ name }) => name),
    );
    expect(first.plans.map(({ name }) => name)).not.toContain("Mug Club");
    expect(first.plans.map(({ id }) => id)).not.toContain(legacyPlanId);

    const paidMug = first.plans.find(({ name }) => name === "Mug Club (Paid)");
    expect(paidMug).toMatchObject({
      program: "club",
      priceCents: 1500,
      billingCadence: "monthly",
      active: true,
      stripePriceId: null,
    });

    const unchanged = await db.execute(sql`
      SELECT id, name, description, program, price_cents, billing_cadence,
        active, stripe_price_id
      FROM plans
      WHERE id = ${legacyPlanId} AND tenant_id = ${hammerTenantId}
    `);
    expect(rows<Record<string, unknown>>(unchanged)[0]).toEqual(originalPlan);

    const membership = await db.execute(sql`
      SELECT id, plan_id, payment_source
      FROM memberships
      WHERE id = ${legacyMembershipId}
        AND tenant_id = ${hammerTenantId}
        AND member_id = ${memberId}
    `);
    expect(rows<Record<string, unknown>>(membership)[0]).toMatchObject({
      id: legacyMembershipId,
      plan_id: legacyPlanId,
      payment_source: "comp",
    });

    const retry = await installHammerClubTiers(hammerTenantId);
    expect(retry.created).toBe(false);
    expect(retry.plans.map(({ id }) => id)).toEqual(
      first.plans.map(({ id }) => id),
    );
  });

  it("refuses to install paid tiers for any other tenant", async () => {
    await expect(installHammerClubTiers(otherTenantId)).rejects.toBeInstanceOf(
      ClubTierTenantScopeError,
    );
  });
});