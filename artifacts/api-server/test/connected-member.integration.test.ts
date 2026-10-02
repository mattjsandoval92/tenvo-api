import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import app from "../src/app";
import { setMemberMailerForTests, tokenHash } from "../src/server/member-auth";
import { createMemberCheckoutReturnState } from "../src/server/member-checkout-return";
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
const originalSessionSecret = process.env.SESSION_SECRET;
const checkoutStateTestSecret = `isolated-checkout-state-${suffix}`;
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

  async function browserLogin(
    tenantId: string,
    address: string,
    options: { forwardedHttps?: boolean } = {},
  ) {
    const codeRequest = request(app).post("/api/auth/request-code")
      .set("X-Tenant-Id", tenantId)
      .set("X-Forwarded-For", `${forwarded}-browser`);
    if (options.forwardedHttps) codeRequest.set("X-Forwarded-Proto", "https");
    await codeRequest.send({ email: address }).expect(200);
    const code = codes.get(address);
    expect(code).toMatch(/^\d{6}$/);
    const verifyRequest = request(app).post("/api/auth/verify-code")
      .set("X-Tenant-Id", tenantId)
      .set("X-Tenvo-Member-Browser", "true");
    if (options.forwardedHttps) verifyRequest.set("X-Forwarded-Proto", "https");
    const response = await verifyRequest.send({ email: address, code }).expect(200);
    const rawCookie = response.headers["set-cookie"];
    const setCookie = Array.isArray(rawCookie) ? rawCookie : rawCookie ? [rawCookie] : [];
    const cookie = setCookie?.find((value) => value.startsWith("tenvo.member.sid="));
    expect(cookie).toBeDefined();
    expect(response.body.token).toBeUndefined();
    expect(cookie).toContain("Path=/api");
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    if (options.forwardedHttps) expect(cookie).toMatch(/Secure/i);
    const expires = new Date(cookie!.match(/Expires=([^;]+)/i)?.[1] ?? "").getTime();
    expect(expires).toBeGreaterThan(Date.now());
    expect(expires - Date.now()).toBeLessThanOrEqual(8 * 60 * 60 * 1000);
    const browserToken = cookie!.split(";", 1)[0]!.slice("tenvo.member.sid=".length);
    const sessionResult = await db.execute(sql`
      SELECT id, tenant_id, member_id, expires_at
      FROM member_sessions WHERE token_hash = ${tokenHash(browserToken)}
      LIMIT 1
    `);
    const session = sessionResult.rows[0] as {
      id: string;
      tenant_id: string;
      member_id: string;
      expires_at: Date;
    };
    return {
      cookie: cookie!.split(";", 1)[0]!,
      memberId: response.body.member.id as string,
      sessionId: session.id,
      tenantId: session.tenant_id,
      expiresAt: new Date(session.expires_at),
    };
  }

  function checkoutReturnState(browser: Awaited<ReturnType<typeof browserLogin>>, now?: number) {
    return createMemberCheckoutReturnState(
      {
        sessionId: browser.sessionId,
        tenantId: browser.tenantId,
        memberId: browser.memberId,
        expiresAt: browser.expiresAt,
      },
      now,
    );
  }

  beforeAll(async () => {
    process.env.SESSION_SECRET = checkoutStateTestSecret;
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
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
  }, 30_000);

  it("enrolls by an in-memory email code and starts incomplete", async () => {
    const response = await request(app).get("/api/me").set("Authorization", `Bearer ${memberToken}`);
    expect(response.body.member).toMatchObject({ id: member, profileComplete: false, phone: null });
  });

  it("restores the same tenant-bound member from the protected browser cookie", async () => {
    const browser = await browserLogin(tenant, `browser-${suffix}@example.test`);
    const response = await request(app)
      .get("/api/me")
      .set("Cookie", browser.cookie)
      .set("X-Tenant-Id", otherTenant)
      .expect(200);
    expect(response.body.member.id).toBe(browser.memberId);
    expect(response.body.member.email).toBe(`browser-${suffix}@example.test`);
    await request(app)
      .get(`/api/members/${otherMember}`)
      .set("Cookie", browser.cookie)
      .expect(403);
  });

  it("rehydrates scheduled cancellation after reload, sign-in and checkout return without reactivation", async () => {
    const address = `cancel-display-${suffix}@example.test`;
    let browser = await browserLogin(tenant, address);
    const planResult = await db.execute(sql`
      INSERT INTO plans (tenant_id,name,program,price_cents,billing_cadence)
      VALUES (${tenant},${`Cancellation display ${suffix}`},'club',1500,'monthly')
      RETURNING id
    `);
    const planId = (planResult.rows[0] as { id: string }).id;
    const end = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const inserted = await db.execute(sql`
      INSERT INTO memberships
        (tenant_id,member_id,plan_id,status,payment_source,current_period_start,current_period_end,cancel_at_period_end)
      VALUES (${tenant},${browser.memberId},${planId},'active','stripe',now()-interval '1 day',${end},true)
      RETURNING id
    `);
    const membershipId = (inserted.rows[0] as { id: string }).id;
    const expected = { id: membershipId, status: "active", cancelAtPeriodEnd: true, currentPeriodEnd: end.toISOString() };
    const read = () => request(app).get("/api/me/identification").set("Cookie", browser.cookie).expect(200);
    expect((await read()).body.membership).toMatchObject(expected);
    expect((await read()).body.membership).toMatchObject(expected); // fresh reload, no local state
    await request(app).post("/api/auth/logout").set("Cookie", browser.cookie)
      .set("X-Tenvo-Member-Browser", "true").expect(200);
    browser = await browserLogin(tenant, address);
    expect((await read()).body.membership).toMatchObject(expected);
    const resume = () => request(app).post("/api/me/checkout-return")
      .set("Cookie", browser.cookie).send({ returnState: checkoutReturnState(browser) }).expect(200);
    expect((await resume()).body.status).toBe("payment_pending");
    expect((await read()).body.membership).toMatchObject(expected);
    for (const status of ["canceled", "past_due", "expired"]) {
      await db.execute(sql`UPDATE memberships SET status=${status} WHERE id=${membershipId}`);
      await resume();
      expect((await read()).body.membership).toMatchObject({ ...expected, status });
      const stored = await db.execute(sql`SELECT status FROM memberships WHERE id=${membershipId}`);
      expect(stored.rows[0]).toMatchObject({ status }); // return never grants coverage
    }
  });

  it("resumes the member on repeated checkout returns without activating coverage", async () => {
    const browser = await browserLogin(tenant, `return-${suffix}@example.test`);
    const returnPath = "/api/me/checkout-return";
    const returnState = checkoutReturnState(browser);
    const first = await request(app)
      .post(returnPath)
      .set("Cookie", browser.cookie)
      .send({ returnState })
      .expect(200);
    const repeated = await request(app)
      .post(returnPath)
      .set("Cookie", browser.cookie)
      .send({ returnState })
      .expect(200);
    expect(first.body).toEqual(repeated.body);
    expect(first.body).toMatchObject({
      status: "payment_pending",
      member: { id: browser.memberId },
    });
    const coverage = await db.execute(sql`
      SELECT count(*)::int AS count FROM memberships
      WHERE tenant_id = ${tenant} AND member_id = ${browser.memberId}
    `);
    expect((coverage.rows[0] as { count: number }).count).toBe(0);
  });

  it("rejects missing, altered, expired, cross-member, and replaced-session checkout states", async () => {
    const address = `state-${suffix}@example.test`;
    const browser = await browserLogin(tenant, address);
    const returnPath = "/api/me/checkout-return";
    const validState = checkoutReturnState(browser);
    await request(app)
      .post(returnPath)
      .set("Cookie", browser.cookie)
      .send({})
      .expect(403);

    const tamperedState = `${validState.slice(0, -1)}${validState.endsWith("a") ? "b" : "a"}`;
    await request(app)
      .post(returnPath)
      .set("Cookie", browser.cookie)
      .send({ returnState: tamperedState })
      .expect(403);

    // Reject alternate base64 encodings of the same signature, too.
    await request(app)
      .post(returnPath)
      .set("Cookie", browser.cookie)
      .send({ returnState: `${validState}=` })
      .expect(403);

    const expiredState = checkoutReturnState(browser, Date.now() - 21 * 60 * 1000);
    await request(app)
      .post(returnPath)
      .set("Cookie", browser.cookie)
      .send({ returnState: expiredState })
      .expect(403);

    const replacementSession = await browserLogin(tenant, address);
    expect(replacementSession.memberId).toBe(browser.memberId);
    expect(replacementSession.sessionId).not.toBe(browser.sessionId);
    await request(app)
      .post(returnPath)
      .set("Cookie", replacementSession.cookie)
      .send({ returnState: validState })
      .expect(403);

    const otherTenantSession = await browserLogin(otherTenant, otherEmail);
    await request(app)
      .post(returnPath)
      .set("Cookie", otherTenantSession.cookie)
      .send({ returnState: validState })
      .expect(403);
  });

  it("rejects tampered and expired browser sessions", async () => {
    const browser = await browserLogin(tenant, `expiry-${suffix}@example.test`);
    const token = browser.cookie.slice("tenvo.member.sid=".length);
    const tamperedToken = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
    await request(app)
      .get("/api/me")
      .set("Cookie", `tenvo.member.sid=${tamperedToken}`)
      .expect(401);

    await db.execute(sql`
      UPDATE member_sessions
      SET expires_at = now() - interval '1 second'
      WHERE token_hash = ${tokenHash(token)}
    `);
    await request(app)
      .get("/api/me")
      .set("Cookie", browser.cookie)
      .expect(401);
  });

  it("rejects cross-origin cookie mutations and revokes a browser session on logout", async () => {
    const browser = await browserLogin(tenant, `logout-${suffix}@example.test`);
    await request(app)
      .post("/api/auth/logout")
      .set("Cookie", browser.cookie)
      .set("Origin", "https://attacker.invalid")
      .expect(403);
    await request(app)
      .post("/api/auth/logout")
      .set("Cookie", browser.cookie)
      .expect(204);
    await request(app)
      .get("/api/me")
      .set("Cookie", browser.cookie)
      .expect(401);
  });

  it("marks and clears the member cookie as Secure behind trusted HTTPS proxy headers", async () => {
    const browser = await browserLogin(
      tenant,
      `secure-cookie-${suffix}@example.test`,
      { forwardedHttps: true },
    );
    const logout = await request(app)
      .post("/api/auth/logout")
      .set("Cookie", browser.cookie)
      .set("X-Forwarded-Proto", "https")
      .expect(204);
    const rawCookies = logout.headers["set-cookie"];
    const clearedCookies = Array.isArray(rawCookies)
      ? rawCookies
      : rawCookies
        ? [rawCookies]
        : [];
    const clearCookie = clearedCookies.find((value) =>
      value.startsWith("tenvo.member.sid="),
    );
    expect(clearCookie).toBeDefined();
    expect(clearCookie).toContain("Path=/api");
    expect(clearCookie).toMatch(/HttpOnly/i);
    expect(clearCookie).toMatch(/SameSite=Lax/i);
    expect(clearCookie).toMatch(/Secure/i);
    expect(clearCookie).toMatch(/Expires=/i);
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
    // Overview is capped to recent members; newly added browser-session
    // fixtures can legitimately move this member outside that recent window.
    expect(overview.body.members).toEqual(expect.any(Array));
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