import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import app from "../src/app";
import { setMemberMailerForTests } from "../src/server/member-auth";
import { setMemberSmsVerifierForTests } from "../src/server/member-sms-auth";

/*
 * This suite is deliberately opt-in: it writes synthetic tenants and is never
 * allowed to run against an accidentally configured production test command.
 */
const enabled =
  process.env.CONNECTED_MEMBER_TEST_DATABASE === "true" &&
  process.env.NODE_ENV !== "production";
const suffix = randomUUID();
const tenantSlug = "hammer-burger";
const otherSlug = `connected-other-${suffix}`;
const email = `member-${suffix}@example.test`;
const otherEmail = `other-${suffix}@example.test`;
const password = `connected-${suffix}`;
const phone = "+14155550101";
const otherPhone = "+14155550102";
const rows = <T>(result: { rows: unknown[] }) => result.rows as T[];
const forwarded = `198.51.100.${(Number.parseInt(suffix.slice(0, 2), 16) % 200) + 1}`;

describe.skipIf(!enabled)("connected member milestone", () => {
  let tenant = "";
  let otherTenant = "";
  let member = "";
  let otherMember = "";
  let managerId = "";
  let staffId = "";
  let locationId = "";
  let passId = "";
  let manager: ReturnType<typeof request.agent>;
  let staff: ReturnType<typeof request.agent>;
  let memberToken = "";
  const codes = new Map<string, string>();

  async function memberLogin(tenantId: string, address: string) {
    await request(app).post("/api/auth/request-code")
      .set("X-Tenant-Id", tenantId).set("X-Forwarded-For", `${forwarded}-member`)
      .send({ email: address }).expect(200);
    const code = codes.get(address);
    expect(code).toMatch(/^\d{6}$/);
    const response = await request(app).post("/api/auth/verify-code")
      .set("X-Tenant-Id", tenantId).send({ email: address, code });
    expect(response.status).toBe(200);
    return response.body.token as string;
  }

  beforeAll(async () => {
    setMemberMailerForTests({
      async sendCode(address, code) {
        codes.set(address, code);
      },
    });
    setMemberSmsVerifierForTests({
      async start() {
        return { sid: `verify-${suffix}` };
      },
      async check(_phone, code) {
        return code === "246810" ? "approved" : "invalid";
      },
    });
    const inserted = await db.execute(sql`
      INSERT INTO tenants (slug,name) VALUES (${tenantSlug},'Connected test'),(${otherSlug},'Connected other')
      RETURNING id,slug
    `);
    tenant = rows<{ id: string; slug: string }>(inserted).find((r) => r.slug === tenantSlug)!.id;
    otherTenant = rows<{ id: string; slug: string }>(inserted).find((r) => r.slug === otherSlug)!.id;
    const members = await db.execute(sql`
      INSERT INTO members (tenant_id,name,email,phone) VALUES
        (${otherTenant},'Other member',${otherEmail},${otherPhone})
      RETURNING id,tenant_id
    `);
    otherMember = rows<{ id: string; tenant_id: string }>(members).find((r) => r.tenant_id === otherTenant)!.id;
    const hash = await bcrypt.hash(password, 4);
    const users = await db.execute(sql`
      INSERT INTO staff_users (tenant_id,name,email,password_hash,role,active) VALUES
        (${tenant},'Connected manager',${`manager-${suffix}@example.test`},${hash},'manager',true),
        (${tenant},'Connected staff',${`staff-${suffix}@example.test`},${hash},'staff',true)
      RETURNING id,email
    `);
    managerId = rows<{ id: string; email: string }>(users).find((r) => r.email.startsWith("manager-"))!.id;
    staffId = rows<{ id: string; email: string }>(users).find((r) => r.email.startsWith("staff-"))!.id;
    const location = await db.execute(sql`
      INSERT INTO locations (tenant_id,name,kind,timezone,active)
      VALUES (${tenant},'Connected counter','fixed','America/Los_Angeles',true)
      RETURNING id
    `);
    locationId = (location.rows[0] as { id: string }).id;
    manager = request.agent(app);
    staff = request.agent(app);
    await manager.post("/api/staff/login").send({ email: `manager-${suffix}@example.test`, password }).expect(200);
    await staff.post("/api/staff/login").send({ email: `staff-${suffix}@example.test`, password }).expect(200);
    memberToken = await memberLogin(tenant, email);
    const enrolled = await db.execute(sql`SELECT id FROM members WHERE tenant_id=${tenant} AND email=${email}`);
    member = (enrolled.rows[0] as { id: string }).id;
    passId = `PASS-${suffix}`;
    await db.execute(sql`
      INSERT INTO passes (tenant_id,member_id,public_id,pin)
      VALUES (${tenant},${member},${passId},${suffix.slice(0, 12)})
    `);
  }, 30_000);

  afterAll(async () => {
    setMemberMailerForTests();
    setMemberSmsVerifierForTests();
    if (tenant) {
      await db.execute(sql`DELETE FROM pos_test_transactions WHERE tenant_id IN (${tenant},${otherTenant})`);
      await db.execute(sql`DELETE FROM pos_test_members WHERE tenant_id IN (${tenant},${otherTenant})`);
      await db.execute(sql`DELETE FROM purchase_point_adjustments WHERE tenant_id IN (${tenant},${otherTenant})`);
      await db.execute(sql`DELETE FROM purchase_point_redemptions WHERE tenant_id IN (${tenant},${otherTenant})`);
      await db.execute(sql`DELETE FROM admin_audit_logs WHERE tenant_id IN (${tenant},${otherTenant})`);
      await db.execute(sql`DELETE FROM shift4_ledgers WHERE tenant_id IN (${tenant},${otherTenant})`);
      await db.execute(sql`DELETE FROM member_sessions WHERE tenant_id IN (${tenant},${otherTenant})`);
      await db.execute(sql`DELETE FROM member_auth_codes WHERE tenant_id IN (${tenant},${otherTenant})`);
      await db.execute(sql`DELETE FROM auth_rate_limits WHERE key LIKE ${`%${suffix}%`}`);
      await db.execute(sql`DELETE FROM tenants WHERE id IN (${tenant},${otherTenant})`);
    }
  }, 30_000);

  it("enrolls by an in-memory email code and starts incomplete", async () => {
    const response = await request(app).get("/api/me").set("Authorization", `Bearer ${memberToken}`);
    expect(response.body.member).toMatchObject({ id: member, profileComplete: false, phone: null });
  });

  it("normalizes profile and exposes the member in overview", async () => {
    const patch = await request(app).patch("/api/me/profile")
      .set("Authorization", `Bearer ${memberToken}`).send({ name: "  Ada Member  ", phone: "(415) 555-0101" });
    expect(patch.status).toBe(200);
    expect(patch.body.member).toMatchObject({
      name: "Ada Member",
      phone,
      phoneVerified: false,
      profileComplete: true,
    });
    await request(app).post("/api/me/phone/request-code")
      .set("Authorization", `Bearer ${memberToken}`).send({ phone }).expect(200);
    const linked = await request(app).post("/api/me/phone/verify-code")
      .set("Authorization", `Bearer ${memberToken}`).send({ phone, code: "246810" }).expect(200);
    expect(linked.body.member).toMatchObject({ name: "Ada Member", phone, phoneVerified: true, profileComplete: true });
    const me = await request(app).get("/api/me").set("Authorization", `Bearer ${memberToken}`).expect(200);
    expect(me.body.member).toMatchObject({ name: "Ada Member", phone });
    const overview = await manager.get("/api/admin/overview").expect(200);
    expect(overview.body.members).toEqual(expect.arrayContaining([expect.objectContaining({ id: member, name: "Ada Member" })]));
    const directory = await manager.get("/api/admin/members").expect(200);
    expect(directory.body.members).toEqual(expect.arrayContaining([expect.objectContaining({ id: member, name: "Ada Member", phone })]));
    const points = await request(app).get("/api/member/points").set("Authorization", `Bearer ${memberToken}`).expect(200);
    expect(points.body).toMatchObject({ balance: 0, pointsPerDollar: 1, history: [] });
  });

  it("rejects malformed profiles and duplicate canonical phones", async () => {
    for (const body of [{ name: "x" }, { name: "Valid", phone: "not-phone" }, { extra: "x" }]) {
      expect((await request(app).patch("/api/me/profile").set("Authorization", `Bearer ${memberToken}`).send(body)).status).toBe(400);
    }
    const secondToken = await memberLogin(tenant, `second-${suffix}@example.test`);
    await request(app).post("/api/me/phone/request-code")
      .set("Authorization", `Bearer ${secondToken}`).send({ phone }).expect(200);
    expect((await request(app).post("/api/me/phone/verify-code")
      .set("Authorization", `Bearer ${secondToken}`).send({ phone, code: "246810" })).status).toBe(409);
    const [thirdToken, fourthToken] = await Promise.all([
      memberLogin(tenant, `third-${suffix}@example.test`),
      memberLogin(tenant, `fourth-${suffix}@example.test`),
    ]);
    const claimedPhone = "(415) 555-0199";
    await Promise.all([
      request(app).post("/api/me/phone/request-code").set("Authorization", `Bearer ${thirdToken}`).send({ phone: claimedPhone }),
      request(app).post("/api/me/phone/request-code").set("Authorization", `Bearer ${fourthToken}`).send({ phone: claimedPhone }),
    ]);
    const claims = await Promise.all([
      request(app).post("/api/me/phone/verify-code").set("Authorization", `Bearer ${thirdToken}`).send({ phone: claimedPhone, code: "246810" }),
      request(app).post("/api/me/phone/verify-code").set("Authorization", `Bearer ${fourthToken}`).send({ phone: claimedPhone, code: "246810" }),
    ]);
    expect(claims.map((response) => response.status).sort()).toEqual([200, 409]);
  });

  it("keeps member and staff tenant boundaries", async () => {
    expect((await request(app).get("/api/member/points").set("Authorization", `Bearer ${memberToken}`).set("X-Tenant-Id", otherTenant)).status).toBe(200);
    expect((await manager.get("/api/admin/points/lookup").query({ phone: otherPhone }).set("X-Tenant-Id", otherTenant)).status).toBe(404);
    expect((await manager.get(`/api/admin/points/members/${otherMember}`).set("X-Tenant-Id", tenant)).status).toBe(404);
    expect((await staff.get("/api/admin/points/lookup").query({ phone })).body.member.id).toBe(member);
  });

  it("supports exact lookup, audited idempotent adjustments, and prevents overspend", async () => {
    expect((await manager.get("/api/admin/points/lookup").query({ phone: "415-555-0101" })).body.member).toMatchObject({ id: member, points_balance: 0 });
    const body = { delta: 12, reason: "welcome correction", idempotencyKey: `adjust-${suffix}`, confirm: true };
    const first = await manager.post(`/api/admin/points/members/${member}/adjustments`).send(body).expect(200);
    expect(first.body).toMatchObject({ delta: 12, before: 0, after: 12 });
    expect(await manager.post(`/api/admin/points/members/${member}/adjustments`).send(body).then((r) => r.body)).toEqual(first.body);
    expect((await manager.post(`/api/admin/points/members/${member}/adjustments`).send({ ...body, delta: 13 })).status).toBe(409);
    expect((await manager.post(`/api/admin/points/members/${member}/adjustments`).send({ delta: -13, reason: "too much", idempotencyKey: `overspend-${suffix}`, confirm: true })).status).toBe(409);
    const concurrentBody = { delta: 5, reason: "concurrent correction", idempotencyKey: `concurrent-${suffix}`, confirm: true };
    const concurrent = await Promise.all(Array.from({ length: 6 }, () =>
      manager.post(`/api/admin/points/members/${member}/adjustments`).send(concurrentBody)
    ));
    expect(concurrent.every((response) => response.status === 200 && response.body.after === 17)).toBe(true);
    const subtract = await manager.post(`/api/admin/points/members/${member}/adjustments`)
      .send({ delta: -2, reason: "manual reversal", idempotencyKey: `subtract-${suffix}`, confirm: true })
      .expect(200);
    expect(subtract.body.after).toBe(15);
    expect((await manager.get("/api/admin/points/lookup").query({ phone: "415-555-0101" })).body.member.points_balance).toBe(15);
    const history = await request(app).get("/api/member/points").set("Authorization", `Bearer ${memberToken}`).expect(200);
    expect(history.body.history).toEqual(expect.arrayContaining([expect.objectContaining({ delta: 12, reason: "welcome correction" })]));
    const audit = await db.execute(sql`SELECT staff_user_id,reason,details FROM admin_audit_logs WHERE tenant_id=${tenant} AND action='purchase_points.adjusted' AND entity_id=${member} AND reason='welcome correction' LIMIT 1`);
    expect(audit.rows[0]).toMatchObject({ staff_user_id: managerId, reason: "welcome correction" });
    expect((audit.rows[0] as { details: { deltaPoints: number } }).details.deltaPoints).toBe(12);
  });

  it("redeems catalog rewards exactly once with canonical staff/member activity", async () => {
    expect((await staff.post(`/api/admin/points/members/${member}/adjustments`).send({
      delta: 500, reason: "not allowed", idempotencyKey: `staff-adjust-${suffix}`, confirm: true,
    })).status).toBe(403);
    expect((await manager.post(`/api/admin/points/members/${member}/adjustments`).send({
      delta: 1, reason: "x", idempotencyKey: `short-reason-${suffix}`, confirm: true,
    })).status).toBe(400);
    await manager.post(`/api/admin/points/members/${member}/adjustments`).send({
      delta: 500, reason: "pilot reward balance", idempotencyKey: `reward-balance-${suffix}`, confirm: true,
    }).expect(200);

    for (const query of [{ email }, { pass: passId }, { phone }]) {
      const lookup = await staff.get("/api/admin/points/lookup").query(query).expect(200);
      expect(lookup.body.member).toMatchObject({ id: member, spendableBalance: 515, lifetimeEarned: 0 });
      expect(lookup.body.rewards).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "fries", points: 150, available: true }),
        expect.objectContaining({ id: "classic-burger", points: 300, available: true }),
      ]));
    }

    const fries = {
      memberId: member,
      rewardId: "fries",
      locationId,
      idempotencyKey: `fries-${suffix}`,
    };
    const first = await staff.post("/api/admin/points/redeem").send(fries).expect(200);
    expect(first.body).toMatchObject({ rewardId: "fries", points: 150, spendableBalance: 365 });
    expect((await staff.post("/api/admin/points/redeem").send(fries).expect(200)).body.id).toBe(first.body.id);
    expect((await staff.post("/api/admin/points/redeem").send({ ...fries, rewardId: "classic-burger" })).status).toBe(409);

    const burger = {
      memberId: member,
      rewardId: "classic-burger",
      locationId,
      idempotencyKey: `burger-${suffix}`,
    };
    const concurrent = await Promise.all(Array.from({ length: 6 }, () =>
      staff.post("/api/admin/points/redeem").send(burger)
    ));
    expect(concurrent.every((response) => response.status === 200)).toBe(true);
    expect(new Set(concurrent.map((response) => response.body.id)).size).toBe(1);
    expect(concurrent[0]!.body.spendableBalance).toBe(65);
    expect((await staff.post("/api/admin/points/redeem").send({
      ...fries, idempotencyKey: `insufficient-${suffix}`,
    })).status).toBe(409);
    expect((await staff.post("/api/admin/points/redeem").send({
      ...fries, memberId: otherMember, idempotencyKey: `cross-tenant-${suffix}`,
    })).status).toBe(404);

    const points = await request(app).get("/api/member/points").set("Authorization", `Bearer ${memberToken}`).expect(200);
    expect(points.body).toMatchObject({ balance: 65, spendableBalance: 65, lifetimePoints: 0, lifetimeEarned: 0 });
    expect(points.body.history).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: "reward_redemption", rewardId: "fries", pointsSpent: 150, staffUserId: staffId, locationId }),
    ]));
    const catalog = await request(app).get("/api/member/points/catalog").set("Authorization", `Bearer ${memberToken}`).expect(200);
    expect(catalog.body).toMatchObject({ spendableBalance: 65 });
    expect(catalog.body.catalog.every((reward: { available: boolean }) => reward.available === false)).toBe(true);
    const history = await request(app).get("/api/member/points/history").set("Authorization", `Bearer ${memberToken}`).expect(200);
    expect(history.body.history).toEqual(expect.arrayContaining([
      expect.objectContaining({ rewardId: "classic-burger", rewardName: "Classic Burger", delta: -300 }),
    ]));
    const audit = await db.execute(sql`
      SELECT staff_user_id,details FROM admin_audit_logs
      WHERE tenant_id=${tenant} AND action='purchase_points.redeemed' AND entity_id=${member}
    `);
    expect(audit.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ staff_user_id: staffId, details: expect.objectContaining({ locationId }) }),
    ]));
  });

  it("runs isolated development POS sandbox without touching real members", async () => {
    const before = await db.execute(sql`SELECT count(*)::int AS count FROM shift4_events WHERE tenant_id=${tenant}`);
    await manager.post("/api/admin/pos-test/init-members").expect(200);
    const balances = await manager.get("/api/admin/pos-test/balances").expect(200);
    expect(balances.body.balances).toHaveLength(2);
    const orderId = `order-${suffix}`;
    expect((await manager.post("/api/admin/pos-test/accrue").send({ phone: "+15550000001", eligibleDollars: 25, orderId, idempotencyKey: `pos-${suffix}` })).body.points).toBe(25);
    expect((await manager.post("/api/admin/pos-test/accrue").send({ phone: "+15550000001", eligibleDollars: 25, orderId, idempotencyKey: `pos-${suffix}` })).body.points).toBe(25);
    expect((await manager.post("/api/admin/pos-test/accrue").send({ phone: "+15550000001", eligibleDollars: 25, orderId, idempotencyKey: `pos-other-${suffix}` })).body).toMatchObject({ points: 25, duplicate: true });
    expect((await manager.post("/api/admin/pos-test/accrue").send({ phone: "+15550000001", eligibleDollars: 24, orderId, idempotencyKey: `pos-conflict-${suffix}` })).status).toBe(409);
    expect((await manager.post("/api/admin/pos-test/accrue").send({ phone: "+15550000001", eligibleDollars: 26, orderId, idempotencyKey: `pos-${suffix}` })).status).toBe(409);
    expect((await manager.post("/api/admin/pos-test/redeem").send({ phone: "+15550000001", points: 10, orderId, idempotencyKey: `redeem-${suffix}` })).body.points).toBe(15);
    expect((await manager.post("/api/admin/pos-test/redeem").send({ phone: "+15550000001", points: 100, orderId, idempotencyKey: `over-${suffix}` })).status).toBe(409);
    const refund = { orderId, idempotencyKey: `refund-${suffix}` };
    expect((await manager.post("/api/admin/pos-test/refund").send(refund)).body.points).toBe(0);
    expect((await manager.post("/api/admin/pos-test/refund").send(refund)).body.points).toBe(0);
    expect((await manager.post("/api/admin/pos-test/refund").send({ orderId, idempotencyKey: `refund-other-${suffix}` })).body).toMatchObject({ points: 0, duplicate: true });
    expect((await manager.post("/api/admin/pos-test/accrue").send({ phone: "+15550000001", eligibleDollars: 2.5, orderId: `fractional-${suffix}`, idempotencyKey: `fractional-${suffix}` })).status).toBe(409);
    expect((await manager.post("/api/admin/pos-test/refund").send({ orderId: "none", idempotencyKey: `missing-${suffix}` })).status).toBe(404);
    const after = await db.execute(sql`SELECT count(*)::int AS count FROM shift4_events WHERE tenant_id=${tenant}`);
    expect(after.rows[0]).toEqual(before.rows[0]);
    expect((await request(app).post("/api/integrations/shift4/v1/configuration").send({})).status).toBe(503);
  });

  it("keeps every live Shift4 route disabled without mutations", async () => {
    const beforeEvents = await db.execute(sql`SELECT count(*)::int AS count FROM shift4_events WHERE tenant_id=${tenant}`);
    const beforeLedger = await db.execute(sql`SELECT state FROM shift4_ledgers WHERE tenant_id=${tenant}`);
    delete process.env.SHIFT4_ENABLED;
    for (const path of ["configuration", "user", "rewards", "purchase/submit", "purchase/void"]) {
      await request(app)
        .post(`/api/integrations/shift4/v1/${path}`)
        .set("Content-Type", "application/json")
        .set("x-access-key", "not-live")
        .send(JSON.stringify({ tenantId: tenant }))
        .expect(503);
    }
    const afterEvents = await db.execute(sql`SELECT count(*)::int AS count FROM shift4_events WHERE tenant_id=${tenant}`);
    const afterLedger = await db.execute(sql`SELECT state FROM shift4_ledgers WHERE tenant_id=${tenant}`);
    expect(afterEvents.rows).toEqual(beforeEvents.rows);
    expect(afterLedger.rows).toEqual(beforeLedger.rows);
  });

  it("allows only explicit development/test environments for every POS sandbox route", async () => {
    const prior = process.env.NODE_ENV;
    try {
      for (const environment of ["production", "staging", "preview", ""]) {
        if (environment) process.env.NODE_ENV = environment;
        else delete process.env.NODE_ENV;
        await manager.get("/api/admin/pos-test/balances").expect(404);
        await manager.post("/api/admin/pos-test/init-members").expect(404);
        await manager.post("/api/admin/pos-test/accrue").send({}).expect(404);
        await manager.post("/api/admin/pos-test/redeem").send({}).expect(404);
        await manager.post("/api/admin/pos-test/refund").send({}).expect(404);
      }
    } finally {
      process.env.NODE_ENV = prior;
    }
  });
});