import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import app from "../src/app";

const suffix = randomUUID();
const password = `phase4-${suffix}`;
let tenantA = "";
let tenantB = "";
let catalogB = "";
let eventB = "";
let agent: ReturnType<typeof request.agent>;

const rows = <T>(result: { rows: unknown[] }) => result.rows as T[];

describe("Phase 4 tenant isolation and report performance", () => {
  beforeAll(async () => {
    const tenants = await db.execute(sql`
      INSERT INTO tenants (slug, name)
      VALUES
        (${`phase4-a-${suffix}`}, 'Phase 4 tenant A'),
        (${`phase4-b-${suffix}`}, 'Phase 4 tenant B')
      RETURNING id, slug
    `);
    tenantA = rows<{ id: string; slug: string }>(tenants)
      .find((row) => row.slug.startsWith("phase4-a-"))!.id;
    tenantB = rows<{ id: string; slug: string }>(tenants)
      .find((row) => row.slug.startsWith("phase4-b-"))!.id;

    const passwordHash = await bcrypt.hash(password, 10);
    await db.execute(sql`
      INSERT INTO staff_users (tenant_id, email, password_hash, name, role, active)
      VALUES (${tenantA}, ${`manager-${suffix}@example.test`}, ${passwordHash}, 'Phase 4 manager', 'manager', true)
    `);

    const locationRows = await db.execute(sql`
      INSERT INTO locations (tenant_id, name, kind)
      VALUES
        (${tenantA}, ${`Phase 4 A ${suffix}`}, 'fixed'),
        (${tenantB}, ${`Phase 4 B ${suffix}`}, 'fixed')
      RETURNING id, tenant_id
    `);
    const locationA = rows<{ id: string; tenant_id: string }>(locationRows)
      .find((row) => row.tenant_id === tenantA)!.id;
    const locationB = rows<{ id: string; tenant_id: string }>(locationRows)
      .find((row) => row.tenant_id === tenantB)!.id;

    const catalog = await db.execute(sql`
      INSERT INTO catalog_items (tenant_id, name, category, price_cents)
      VALUES (${tenantB}, 'Known tenant B record', 'test', 100)
      RETURNING id
    `);
    catalogB = rows<{ id: string }>(catalog)[0]!.id;

    const event = await db.execute(sql`
      INSERT INTO events (tenant_id, location_id, title, start_at, end_at)
      VALUES (${tenantB}, ${locationB}, 'Known tenant B event', now(), now() + interval '1 hour')
      RETURNING id
    `);
    eventB = rows<{ id: string }>(event)[0]!.id;

    const member = await db.execute(sql`
      INSERT INTO members (tenant_id, name, email)
      VALUES (${tenantA}, 'Report member', ${`report-${suffix}@example.test`})
      RETURNING id
    `);
    const plan = await db.execute(sql`
      INSERT INTO plans (tenant_id, name, price_cents, billing_cadence, benefits)
      VALUES (${tenantA}, ${`Report plan ${suffix}`}, 1000, 'monthly', '[]'::jsonb)
      RETURNING id
    `);
    const membership = await db.execute(sql`
      INSERT INTO memberships (
        tenant_id, member_id, plan_id, status, payment_source,
        current_period_start, current_period_end
      )
      VALUES (
        ${tenantA}, ${rows<{ id: string }>(member)[0]!.id},
        ${rows<{ id: string }>(plan)[0]!.id}, 'active', 'comp',
        now() - interval '1 day', now() + interval '29 days'
      )
      RETURNING id
    `);
    const membershipId = rows<{ id: string }>(membership)[0]!.id;

    await db.execute(sql`
      INSERT INTO redemptions (
        tenant_id, membership_id, member_id, location_id, benefit_key,
        quantity, redeemed_at, idempotency_key, source
      )
      SELECT
        ${tenantA}, ${membershipId}, ${rows<{ id: string }>(member)[0]!.id},
        ${locationA}, 'performance_key', 1,
        now() - (series % 60) * interval '1 day',
        ${`phase4-${suffix}-`} || series::text, 'manual'
      FROM generate_series(1, 50000) AS series
    `);

    agent = request.agent(app);
    await agent.post("/api/staff/login").send({
      email: `manager-${suffix}@example.test`,
      password,
    }).expect(200);
  }, 60_000);

  afterAll(async () => {
    await db.execute(sql`DELETE FROM tenants WHERE id IN (${tenantA}, ${tenantB})`);
  }, 30_000);

  it("returns 404 for known tenant B direct record URLs", async () => {
    const results = await Promise.all([
      agent.patch(`/api/admin/catalog/${catalogB}`).send({ name: "Blocked" }),
      agent.delete(`/api/admin/catalog/${catalogB}`),
      agent.patch(`/api/admin/events/${eventB}`).send({ title: "Blocked" }),
      agent.delete(`/api/admin/events/${eventB}`),
    ]);
    const statuses = results.map((response) => response.status);
    console.log({ crossTenantDirectRecordStatuses: statuses });
    expect(statuses).toEqual([404, 404, 404, 404]);
  });

  it("runs members-at-risk under 500ms against 50,000 redemptions", async () => {
    const started = performance.now();
    const response = await agent
      .get("/api/admin/reports/members-at-risk")
      .query({ start: "2020-01-01T00:00:00.000Z", end: new Date().toISOString() })
      .expect(200);
    const elapsedMs = performance.now() - started;
    console.log({
      membersAtRisk: {
        seededRedemptions: 50000,
        elapsedMs: Number(elapsedMs.toFixed(2)),
        resultCount: response.body.members.length,
      },
    });
    expect(elapsedMs).toBeLessThan(500);
  });
});