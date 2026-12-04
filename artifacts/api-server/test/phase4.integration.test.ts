import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import app from "../src/app";
import { ensureLaunchFeatures } from "../src/routes/launch-features";

const suffix = randomUUID();
const password = `phase4-${suffix}`;
let tenantA = "";
let tenantB = "";
let catalogB = "";
let eventB = "";
let memberA = "";
let memberB = "";
let planA = "";
let planB = "";
let locationB = "";
let staffA = "";
let staffB = "";
let managerAgent: ReturnType<typeof request.agent>;
let agent: ReturnType<typeof request.agent>;

const rows = <T>(result: { rows: unknown[] }) => result.rows as T[];

describe("Phase 4 tenant isolation and report performance", () => {
  beforeAll(async () => {
    await ensureLaunchFeatures();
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
    const owner = await db.execute(sql`
      INSERT INTO staff_users (tenant_id, email, password_hash, name, role, active)
      VALUES (${tenantA}, ${`manager-${suffix}@example.test`}, ${passwordHash}, 'Phase 4 owner', 'owner', true)
      RETURNING id
    `);
    staffA = rows<{ id: string }>(owner)[0]!.id;
    const managerEmail = `manager-only-${suffix}@example.test`;
    await db.execute(sql`
      INSERT INTO staff_users (tenant_id, email, password_hash, name, role, active)
      VALUES (${tenantA}, ${managerEmail}, ${passwordHash}, 'Phase 4 manager', 'manager', true)
    `);
    managerAgent = request.agent(app);
    await managerAgent.post("/api/staff/login").send({
      email: managerEmail,
      password,
    }).expect(200);

    const locationRows = await db.execute(sql`
      INSERT INTO locations (tenant_id, name, kind)
      VALUES
        (${tenantA}, ${`Phase 4 A ${suffix}`}, 'fixed'),
        (${tenantB}, ${`Phase 4 B ${suffix}`}, 'fixed')
      RETURNING id, tenant_id
    `);
    const locationA = rows<{ id: string; tenant_id: string }>(locationRows)
      .find((row) => row.tenant_id === tenantA)!.id;
    locationB = rows<{ id: string; tenant_id: string }>(locationRows)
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
      VALUES
        (${tenantA}, 'Report member', ${`report-${suffix}@example.test`}),
        (${tenantB}, 'Known tenant B member', ${`member-b-${suffix}@example.test`})
      RETURNING id, tenant_id
    `);
    memberA = rows<{ id: string; tenant_id: string }>(member).find((row) => row.tenant_id === tenantA)!.id;
    memberB = rows<{ id: string; tenant_id: string }>(member).find((row) => row.tenant_id === tenantB)!.id;
    const plan = await db.execute(sql`
      INSERT INTO plans (tenant_id, name, price_cents, billing_cadence, benefits)
      VALUES
        (${tenantA}, ${`Report plan ${suffix}`}, 1000, 'monthly',
          '[{"key":"performance_key","label":"Performance benefit","type":"countable","quantity":10,"period":"month"}]'::jsonb),
        (${tenantB}, ${`Known tenant B plan ${suffix}`}, 1200, 'monthly', '[]'::jsonb)
      RETURNING id, tenant_id
    `);
    planA = rows<{ id: string; tenant_id: string }>(plan).find((row) => row.tenant_id === tenantA)!.id;
    planB = rows<{ id: string; tenant_id: string }>(plan).find((row) => row.tenant_id === tenantB)!.id;
    const staff = await db.execute(sql`
      INSERT INTO staff_users (tenant_id, email, name, role, active)
      VALUES (${tenantB}, ${`staff-b-${suffix}@example.test`}, 'Known tenant B staff', 'staff', true)
      RETURNING id
    `);
    staffB = rows<{ id: string }>(staff)[0]!.id;
    const membership = await db.execute(sql`
      INSERT INTO memberships (
        tenant_id, member_id, plan_id, status, payment_source,
        current_period_start, current_period_end
      )
      VALUES (
        ${tenantA}, ${memberA},
        ${planA}, 'active', 'comp',
        now() - interval '1 day', now() + interval '29 days'
      )
      RETURNING id
    `);
    const membershipId = rows<{ id: string }>(membership)[0]!.id;
    await db.execute(sql`
      INSERT INTO entitlements (
        tenant_id, membership_id, period_start, period_end, balances
      ) VALUES (
        ${tenantA}, ${membershipId}, now() - interval '1 day', now() + interval '29 days',
        '{"performance_key":{"remaining":10}}'::jsonb
      )
    `);

    await db.execute(sql`
      INSERT INTO redemptions (
        tenant_id, membership_id, member_id, location_id, benefit_key,
        quantity, redeemed_at, idempotency_key, source
      )
      SELECT
        ${tenantA}, ${membershipId}, ${memberA},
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
      agent.get(`/api/admin/members/${memberB}`),
      agent.get(`/api/admin/plans/${planB}`),
      agent.get(`/api/admin/locations/${locationB}`),
      agent.get(`/api/admin/staff/${staffB}`),
    ]);
    const statuses = results.map((response) => response.status);
    console.log({ crossTenantDirectRecordStatuses: statuses });
    expect(statuses).toEqual([404, 404, 404, 404, 404, 404, 404, 404]);
  });

  it("lets an owner reset staff password and PIN without returning either value", async () => {
    const nextPassword = `next-${suffix}`;
    const nextPin = "864209";
    const passwordResponse = await agent
      .post(`/api/admin/staff/${staffA}/reset-password`)
      .send({ password: nextPassword })
      .expect(204);
    const pinResponse = await agent
      .post(`/api/admin/staff/${staffA}/reset-pin`)
      .send({ pin: nextPin })
      .expect(204);
    const stored = await db.execute(sql`
      SELECT password_hash, pin_hash FROM staff_users WHERE id = ${staffA}
    `);
    const hashes = rows<{ password_hash: string; pin_hash: string }>(stored)[0]!;

    expect(passwordResponse.text).toBe("");
    expect(pinResponse.text).toBe("");
    expect(await bcrypt.compare(nextPassword, hashes.password_hash)).toBe(true);
    expect(await bcrypt.compare(nextPin, hashes.pin_hash)).toBe(true);
  });

  it("signs a staff member out everywhere when an owner resets their password", async () => {
    const email = `reset-signout-${suffix}@example.test`;
    const created = await db.execute(sql`
      INSERT INTO staff_users (tenant_id, email, password_hash, name, role, active)
      VALUES (${tenantA}, ${email}, ${await bcrypt.hash(password, 10)}, 'Phase 4 reset target', 'staff', true)
      RETURNING id
    `);
    const targetId = rows<{ id: string }>(created)[0]!.id;
    const target = request.agent(app);
    await target.post("/api/staff/login").send({ email, password }).expect(200);
    await target.get("/api/staff/me").expect(200);

    const nextPassword = `reset-${suffix}-new`;
    await agent.post(`/api/admin/staff/${targetId}/reset-password`).send({ password: nextPassword }).expect(204);

    // Their existing session ends; the owner who reset it stays signed in.
    const ended = await target.get("/api/staff/me").expect(401);
    expect(ended.body.error).toBe("STAFF_SESSION_INVALID");
    await agent.get("/api/staff/me").expect(200);
    // The old password no longer works and the new one does.
    await request(app).post("/api/staff/login").send({ email, password }).expect(401);
    await request(app).post("/api/staff/login").send({ email, password: nextPassword }).expect(200);
  });

  it("does not let dashboard staff issue memberships", async () => {
    const before = await db.execute(sql`
      SELECT count(*)::int AS count
      FROM memberships
      WHERE tenant_id = ${tenantA} AND member_id = ${memberA}
    `);

    await agent
      .post(`/api/admin/members/${memberA}/comp`)
      .send({ planId: planA })
      .expect(404);

    const after = await db.execute(sql`
      SELECT count(*)::int AS count
      FROM memberships
      WHERE tenant_id = ${tenantA} AND member_id = ${memberA}
    `);

    expect(rows<{ count: number }>(after)[0]!.count)
      .toBe(rows<{ count: number }>(before)[0]!.count);
  });

  it("looks up only tenant members and returns redeemable benefit balances", async () => {
    const response = await agent
      .get("/api/staff/member-lookup")
      .query({ q: `report-${suffix}@example.test` })
      .expect(200);

    expect(response.body.member.id).toBe(memberA);
    expect(response.body.membership.planName).toBe(`Report plan ${suffix}`);
    expect(response.body.entitlements).toEqual([
      expect.objectContaining({
        benefitKey: "performance_key",
        quantityTotal: 10,
        quantityRemaining: 10,
      }),
    ]);

    await agent
      .get("/api/staff/member-lookup")
      .query({ q: `member-b-${suffix}@example.test` })
      .expect(404);

    const locationsResponse = await agent.get("/api/staff/locations").expect(200);
    expect(locationsResponse.body.locations).toHaveLength(1);
    expect(locationsResponse.body.locations[0].id).not.toBe(locationB);
  });

  it("exports correct CSV headers and row count for a date range", async () => {
    const response = await agent
      .get("/api/admin/reports/visits-by-location")
      .query({
        start: "2020-01-01T00:00:00.000Z",
        end: new Date(Date.now() + 86_400_000).toISOString(),
        format: "csv",
      })
      .expect(200);
    const lines = response.text.trim().split("\n");
    console.log({ csvExport: { headers: lines[0], rowCount: lines.length - 1 } });
    expect(lines[0]).toBe("location_id,location_name,visits");
    expect(lines).toHaveLength(2);
  });

  it("warns before changing a benefit key present in redemption history", async () => {
    const response = await agent.patch(`/api/admin/plans/${planA}`).send({
      benefits: [{
        key: "replacement_key",
        label: "Replacement benefit",
        type: "countable",
        quantity: 10,
        period: "month",
      }],
    }).expect(409);
    console.log({ benefitKeyWarning: response.body });
    expect(response.body.error).toBe("BENEFIT_KEY_HISTORY_WARNING");
    expect(response.body.warning.usedKeys).toEqual(["performance_key"]);
  });

  it("records a balance adjustment and its required reason in the audit log", async () => {
    const reason = `Phase 4 gate adjustment ${suffix}`;
    await agent.post(`/api/admin/members/${memberA}/balance-adjustments`).send({
      benefitKey: "performance_key",
      delta: 2,
      reason,
    }).expect(200);
    const audit = await db.execute(sql`
      SELECT action, entity_id, reason, details
      FROM admin_audit_logs
      WHERE tenant_id = ${tenantA}
        AND entity_type = 'member'
        AND entity_id = ${memberA}
        AND action = 'balance.adjusted'
      ORDER BY created_at DESC
      LIMIT 1
    `);
    console.log({ balanceAdjustmentAudit: audit.rows[0] });
    expect(audit.rows[0]).toMatchObject({ action: "balance.adjusted", entity_id: memberA, reason });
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

  it("permanently deletes a member's linked Tenvo history and frees their verified phone", async () => {
    const phone = "+14155550100";
    await db.execute(sql`
      UPDATE members
      SET phone = ${phone}, phone_verified_at = now()
      WHERE id = ${memberA} AND tenant_id = ${tenantA}
    `);
    await db.execute(sql`
      INSERT INTO member_sessions (tenant_id, member_id, token_hash, expires_at)
      VALUES (${tenantA}, ${memberA}, ${`delete-session-${suffix}`}, now() + interval '1 hour')
    `);
    await db.execute(sql`
      INSERT INTO purchase_point_adjustments (
        tenant_id, member_id, staff_user_id, delta_units, reason,
        before_units, after_units, idempotency_key, fingerprint
      ) VALUES (
        ${tenantA}, ${memberA}, ${staffA}, 100, 'Deletion test adjustment',
        0, 100, ${`delete-adjustment-${suffix}`}, 'test-fingerprint'
      )
    `);
    await db.execute(sql`
      INSERT INTO shift4_events (tenant_id, store_id, operation, outcome, member_id, purchase_id)
      VALUES (${tenantA}, 'deletion-test-store', 'redeem', 'applied', ${memberA}, ${`delete-purchase-${suffix}`})
    `);
    await db.execute(sql`
      INSERT INTO member_identifiers (tenant_id, member_id, lookup_code, qr_token)
      VALUES (${tenantA}, ${memberA}, '4173', ${`delete-qr-token-${suffix}`})
    `);

    await agent.delete(`/api/admin/members/${memberB}`).expect(404);
    const otherTenantMember = await db.execute(sql`
      SELECT id FROM members WHERE id = ${memberB} AND tenant_id = ${tenantB}
    `);
    expect(otherTenantMember.rows).toHaveLength(1);
    await managerAgent.delete(`/api/admin/members/${memberA}`).expect(403);

    await agent.delete(`/api/admin/members/${memberA}`).expect(204);
    await agent.get(`/api/admin/members/${memberA}`).expect(404);

    const remainingMemberRecords = await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM members WHERE id = ${memberA}) AS members,
        (SELECT count(*)::int FROM memberships WHERE tenant_id = ${tenantA} AND member_id = ${memberA}) AS memberships,
        (SELECT count(*)::int FROM entitlements WHERE tenant_id = ${tenantA}) AS entitlements,
        (SELECT count(*)::int FROM redemptions WHERE tenant_id = ${tenantA} AND member_id = ${memberA}) AS redemptions,
        (SELECT count(*)::int FROM member_sessions WHERE tenant_id = ${tenantA} AND member_id = ${memberA}) AS sessions,
        (SELECT count(*)::int FROM purchase_point_adjustments WHERE tenant_id = ${tenantA} AND member_id = ${memberA}) AS point_adjustments,
        (SELECT count(*)::int FROM shift4_events WHERE tenant_id = ${tenantA} AND member_id = ${memberA}) AS shift4_events
    `);
    expect(remainingMemberRecords.rows[0]).toEqual({
      members: 0,
      memberships: 0,
      entitlements: 0,
      redemptions: 0,
      sessions: 0,
      point_adjustments: 0,
      shift4_events: 0,
    });

    const identifier = await db.execute(sql`
      SELECT member_id FROM member_identifiers
      WHERE tenant_id = ${tenantA} AND lookup_code = '4173'
    `);
    expect(identifier.rows).toEqual([{ member_id: null }]);

    const audit = await db.execute(sql`
      SELECT action, entity_id FROM admin_audit_logs
      WHERE tenant_id = ${tenantA} AND entity_type = 'member'
        AND entity_id = ${memberA} AND action = 'member.deleted'
    `);
    expect(audit.rows).toEqual([{ action: "member.deleted", entity_id: memberA }]);

    const replacement = await db.execute(sql`
      INSERT INTO members (tenant_id, name, email, phone, phone_verified_at)
      VALUES (${tenantA}, 'Replacement member', ${`replacement-${suffix}@example.test`}, ${phone}, now())
      RETURNING id
    `);
    expect(replacement.rows).toHaveLength(1);
  });
});