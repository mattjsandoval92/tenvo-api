import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, like, or, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  authRateLimits,
  memberPhoneChallenges,
  members,
  tenants,
} from "@workspace/db/schema";
import app from "../src/app";
import { setMemberMailerForTests } from "../src/server/member-auth";
import {
  setMemberSmsVerifierForTests,
  type MemberSmsVerifier,
} from "../src/server/member-sms-auth";

const enabled =
  process.env.MEMBER_SMS_TEST_DATABASE === "true" &&
  process.env.NODE_ENV !== "production";
const suffix = randomUUID();
const email = `sms-existing-${suffix}@example.test`;
const passwordlessCode = "246810";
const legacyPhone = "+14155550120";
const newPhone = "+14155550121";
const crossTenantPhone = "+14155550122";
const expiredPhone = "+14155550123";
const lockedPhone = "+14155550124";
const throttlePhone = "+14155550125";
const providerFailurePhone = "+14155550126";
const claimRacePhone = "+14155550127";
const sharedTenantPhone = "+14155550188";
const appSignupPhone = "+14155550129";
const ip = `192.0.2.${(Number.parseInt(suffix.slice(0, 2), 16) % 200) + 1}`;

describe.skipIf(!enabled)("member SMS verification", () => {
  let tenantId = "";
  let otherTenantId = "";
  let existingMemberId = "";
  let existingToken = "";
  let failStart = false;
  let failCheck = false;
  const emailCodes = new Map<string, string>();
  const startedPhones: string[] = [];
  let preservedMembershipId = "";
  let preservedEntitlementId = "";

  const smsVerifier: MemberSmsVerifier = {
    async start(phone) {
      if (failStart) throw new Error("synthetic provider start failure");
      startedPhones.push(phone);
      return { sid: `VE${randomUUID().replaceAll("-", "")}` };
    },
    async check(_phone, code) {
      if (failCheck) throw new Error("synthetic provider check failure");
      return code === passwordlessCode ? "approved" : "invalid";
    },
  };

  async function emailLogin(
    targetTenant = tenantId,
    address = email,
    forwarded = `${ip}-email`,
  ): Promise<string> {
    await request(app)
      .post("/api/auth/request-code")
      .set("X-Tenant-Id", targetTenant)
      .set("X-Forwarded-For", forwarded)
      .send({ email: address })
      .expect(200);
    const code = emailCodes.get(address);
    expect(code).toMatch(/^\d{6}$/);
    const response = await request(app)
      .post("/api/auth/verify-code")
      .set("X-Tenant-Id", targetTenant)
      .send({ email: address, code })
      .expect(200);
    return response.body.token as string;
  }

  function requestPhone(
    phone: string,
    targetTenant = tenantId,
    forwarded = ip,
  ) {
    return request(app)
      .post("/api/auth/phone/request-code")
      .set("X-Tenant-Id", targetTenant)
      .set("X-Forwarded-For", forwarded)
      .send({ phone });
  }

  function verifyPhone(
    phone: string,
    code = passwordlessCode,
    targetTenant = tenantId,
    forwarded = ip,
  ) {
    return request(app)
      .post("/api/auth/phone/verify-code")
      .set("X-Tenant-Id", targetTenant)
      .set("X-Forwarded-For", forwarded)
      .send({ phone, code });
  }

  beforeAll(async () => {
    setMemberMailerForTests({
      async sendCode(address, code) {
        emailCodes.set(address, code);
      },
    });
    setMemberSmsVerifierForTests(smsVerifier);
    const inserted = await db
      .insert(tenants)
      .values([
        { slug: `sms-${suffix}`, name: "SMS test" },
        { slug: `sms-other-${suffix}`, name: "SMS other" },
      ])
      .returning();
    tenantId = inserted[0]!.id;
    otherTenantId = inserted[1]!.id;
    const [member] = await db
      .insert(members)
      .values({
        tenantId,
        email,
        name: "Existing SMS member",
        phone: "(415) 555-0120",
      })
      .returning();
    existingMemberId = member!.id;
    existingToken = await emailLogin();
    const preserved = await db.execute(sql`
      WITH inserted_plan AS (
        INSERT INTO plans (
          tenant_id, name, price_cents, billing_cadence, benefits
        ) VALUES (
          ${tenantId}, ${`Preserved plan ${suffix}`}, 2500, 'monthly',
          ${JSON.stringify([{ key: "visit", type: "countable", quantity: 4, period: "monthly" }])}::jsonb
        )
        RETURNING id
      ), inserted_membership AS (
        INSERT INTO memberships (
          tenant_id, member_id, plan_id, status, payment_source,
          current_period_start, current_period_end, consecutive_periods
        )
        SELECT
          ${tenantId}, ${existingMemberId}, id, 'active', 'pos',
          now() - interval '2 days', now() + interval '28 days', 3
        FROM inserted_plan
        RETURNING id
      )
      INSERT INTO entitlements (
        tenant_id, membership_id, period_start, period_end, balances, version
      )
      SELECT
        ${tenantId}, id, now() - interval '2 days', now() + interval '28 days',
        ${JSON.stringify({ visit: { remaining: 3, used: 1 } })}::jsonb, 7
      FROM inserted_membership
      RETURNING id, membership_id
    `);
    const preservedRow = preserved.rows[0] as {
      id: string;
      membership_id: string;
    };
    preservedEntitlementId = preservedRow.id;
    preservedMembershipId = preservedRow.membership_id;
    await db.execute(sql`
      INSERT INTO shift4_ledgers (tenant_id, state)
      VALUES (
        ${tenantId},
        ${JSON.stringify({
          version: 1,
          balances: [[JSON.stringify([tenantId, existingMemberId]), 4200]],
          offers: [],
          purchases: [],
        })}::jsonb
      )
    `);
  }, 30_000);

  afterAll(async () => {
    setMemberMailerForTests();
    setMemberSmsVerifierForTests();
    await db.delete(authRateLimits).where(
      or(
        like(authRateLimits.key, `%${suffix}%`),
        like(authRateLimits.key, `%${tenantId}%`),
        like(authRateLimits.key, `%${otherTenantId}%`),
        like(authRateLimits.key, `${ip}%`),
      ),
    );
    if (tenantId) {
      await db.execute(sql`
        DELETE FROM shift4_ledgers
        WHERE tenant_id IN (${tenantId}, ${otherTenantId})
      `);
      await db.delete(tenants).where(eq(tenants.id, tenantId));
      await db.delete(tenants).where(eq(tenants.id, otherTenantId));
    }
  }, 30_000);

  it("does not authenticate an existing unverified phone until the member links it", async () => {
    await requestPhone(legacyPhone).expect(200);
    const denied = await verifyPhone(legacyPhone);
    expect(denied.status).toBe(409);
    expect(denied.body.error).toBe("PHONE_LINK_REQUIRED");

    await request(app)
      .post("/api/me/phone/request-code")
      .set("Authorization", `Bearer ${existingToken}`)
      .set("X-Forwarded-For", `${ip}-link`)
      .send({ phone: legacyPhone })
      .expect(200);
    const linked = await request(app)
      .post("/api/me/phone/verify-code")
      .set("Authorization", `Bearer ${existingToken}`)
      .set("X-Forwarded-For", `${ip}-link`)
      .send({ phone: legacyPhone, code: passwordlessCode })
      .expect(200);
    expect(linked.body.member).toMatchObject({
      id: existingMemberId,
      phone: legacyPhone,
      phoneVerified: true,
    });

    await db
      .update(authRateLimits)
      .set({ count: 0 })
      .where(like(authRateLimits.key, `%${legacyPhone}%`));
    await db
      .update(memberPhoneChallenges)
      .set({ createdAt: new Date(Date.now() - 61_000) })
      .where(
        and(
          eq(memberPhoneChallenges.tenantId, tenantId),
          eq(memberPhoneChallenges.phone, legacyPhone),
          eq(memberPhoneChallenges.purpose, "login"),
        ),
      );
    await requestPhone(legacyPhone, tenantId, `${ip}-linked-login`).expect(200);
    const login = await verifyPhone(
      legacyPhone,
      passwordlessCode,
      tenantId,
      `${ip}-linked-login`,
    );
    expect(login.status).toBe(200);
    expect(login.body.member.id).toBe(existingMemberId);
    const points = await request(app)
      .get("/api/member/points")
      .set("Authorization", `Bearer ${login.body.token}`)
      .expect(200);
    expect(points.body.balance).toBe(42);
    const preserved = await db.execute(sql`
      SELECT
        m.id AS member_id,
        ms.id AS membership_id,
        ms.status::text AS membership_status,
        ms.consecutive_periods,
        e.id AS entitlement_id,
        e.balances,
        e.version,
        l.state
      FROM members m
      JOIN memberships ms ON ms.member_id = m.id AND ms.tenant_id = m.tenant_id
      JOIN entitlements e ON e.membership_id = ms.id AND e.tenant_id = m.tenant_id
      JOIN shift4_ledgers l ON l.tenant_id = m.tenant_id
      WHERE m.id = ${existingMemberId}
        AND m.tenant_id = ${tenantId}
    `);
    expect(preserved.rows).toHaveLength(1);
    expect(preserved.rows[0]).toMatchObject({
      member_id: existingMemberId,
      membership_id: preservedMembershipId,
      membership_status: "active",
      consecutive_periods: 3,
      entitlement_id: preservedEntitlementId,
      balances: { visit: { remaining: 3, used: 1 } },
      version: 7,
    });
  });

  it("normalizes SMS inputs, rejects malformed phones, and scopes uniqueness by tenant", async () => {
    const firstEmail = `shared-first-${suffix}@example.test`;
    const secondEmail = `shared-second-${suffix}@example.test`;
    const duplicateEmail = `shared-duplicate-${suffix}@example.test`;
    const [firstToken, secondToken, duplicateToken] = await Promise.all([
      emailLogin(tenantId, firstEmail, `${ip}-shared-first-email`),
      emailLogin(otherTenantId, secondEmail, `${ip}-shared-second-email`),
      emailLogin(tenantId, duplicateEmail, `${ip}-shared-duplicate-email`),
    ]);
    const beforeStarts = startedPhones.length;

    await request(app)
      .post("/api/me/phone/request-code")
      .set("Authorization", `Bearer ${firstToken}`)
      .set("X-Forwarded-For", `${ip}-shared-first`)
      .send({ phone: "(415) 555-0188" })
      .expect(200);
    await request(app)
      .post("/api/me/phone/verify-code")
      .set("Authorization", `Bearer ${firstToken}`)
      .set("X-Forwarded-For", `${ip}-shared-first`)
      .send({ phone: sharedTenantPhone, code: passwordlessCode })
      .expect(200);

    await request(app)
      .post("/api/me/phone/request-code")
      .set("Authorization", `Bearer ${secondToken}`)
      .set("X-Forwarded-For", `${ip}-shared-second`)
      .send({ phone: sharedTenantPhone })
      .expect(200);
    await request(app)
      .post("/api/me/phone/verify-code")
      .set("Authorization", `Bearer ${secondToken}`)
      .set("X-Forwarded-For", `${ip}-shared-second`)
      .send({ phone: "1-415-555-0188", code: passwordlessCode })
      .expect(200);

    await request(app)
      .post("/api/me/phone/request-code")
      .set("Authorization", `Bearer ${duplicateToken}`)
      .set("X-Forwarded-For", `${ip}-shared-duplicate`)
      .send({ phone: "415.555.0188" })
      .expect(200);
    const duplicate = await request(app)
      .post("/api/me/phone/verify-code")
      .set("Authorization", `Bearer ${duplicateToken}`)
      .set("X-Forwarded-For", `${ip}-shared-duplicate`)
      .send({ phone: sharedTenantPhone, code: passwordlessCode });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toBe("PHONE_IN_USE");

    expect(startedPhones.slice(beforeStarts)).toEqual([
      sharedTenantPhone,
      sharedTenantPhone,
      sharedTenantPhone,
    ]);

    for (const phone of ["not-phone", "+44 20 7946 0958", "41555"]) {
      await request(app)
        .post("/api/auth/phone/request-code")
        .set("X-Tenant-Id", tenantId)
        .send({ phone })
        .expect(400);
      await request(app)
        .post("/api/auth/phone/verify-code")
        .set("X-Tenant-Id", tenantId)
        .send({ phone, code: passwordlessCode })
        .expect(400);
    }
  });

  it("creates a phone-only member without fabricating an email and prevents code reuse", async () => {
    await requestPhone(newPhone, tenantId, `${ip}-new`).expect(200);
    const first = await verifyPhone(
      newPhone,
      passwordlessCode,
      tenantId,
      `${ip}-new`,
    );
    expect(first.status).toBe(200);
    expect(first.body.member).toMatchObject({
      email: null,
      phone: newPhone,
      phoneVerified: true,
      profileComplete: false,
    });
    expect((await verifyPhone(newPhone, passwordlessCode, tenantId, `${ip}-new`)).status).toBe(401);
  });

  it("prioritizes authenticated linking over concurrent phone-only signup", async () => {
    await requestPhone(claimRacePhone, tenantId, `${ip}-claim-race`).expect(200);
    await request(app)
      .post("/api/me/phone/request-code")
      .set("Authorization", `Bearer ${existingToken}`)
      .set("X-Forwarded-For", `${ip}-claim-race`)
      .send({ phone: claimRacePhone })
      .expect(200);

    const [login, link] = await Promise.all([
      verifyPhone(
        claimRacePhone,
        passwordlessCode,
        tenantId,
        `${ip}-claim-race`,
      ),
      request(app)
        .post("/api/me/phone/verify-code")
        .set("Authorization", `Bearer ${existingToken}`)
        .set("X-Forwarded-For", `${ip}-claim-race`)
        .send({ phone: claimRacePhone, code: passwordlessCode }),
    ]);
    expect(login.status).toBe(409);
    expect(login.body.error).toBe("PHONE_LINK_REQUIRED");
    expect(link.status).toBe(200);
    expect(link.body.member.id).toBe(existingMemberId);

    const owners = await db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.tenantId, tenantId),
          eq(members.phone, claimRacePhone),
        ),
      );
    expect(owners).toEqual([{ id: existingMemberId }]);
  });

  it("rejects cross-tenant and expired verification attempts", async () => {
    await requestPhone(crossTenantPhone, tenantId, `${ip}-cross`).expect(200);
    expect(
      (await verifyPhone(
        crossTenantPhone,
        passwordlessCode,
        otherTenantId,
        `${ip}-cross`,
      )).status,
    ).toBe(401);

    await requestPhone(expiredPhone, tenantId, `${ip}-expired`).expect(200);
    await db
      .update(memberPhoneChallenges)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(
        and(
          eq(memberPhoneChallenges.tenantId, tenantId),
          eq(memberPhoneChallenges.phone, expiredPhone),
        ),
      );
    expect(
      (await verifyPhone(
        expiredPhone,
        passwordlessCode,
        tenantId,
        `${ip}-expired`,
      )).status,
    ).toBe(401);
  });

  it("locks a challenge after five wrong codes", async () => {
    await requestPhone(lockedPhone, tenantId, `${ip}-locked`).expect(200);
    await db
      .update(memberPhoneChallenges)
      .set({ createdAt: new Date(Date.now() - 61_000) })
      .where(
        and(
          eq(memberPhoneChallenges.tenantId, tenantId),
          eq(memberPhoneChallenges.phone, lockedPhone),
        ),
      );
    await requestPhone(lockedPhone, tenantId, `${ip}-locked`).expect(200);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(
        (await verifyPhone(lockedPhone, "000000", tenantId, `${ip}-locked`))
          .status,
      ).toBe(401);
    }
    expect(
      (await verifyPhone(
        lockedPhone,
        passwordlessCode,
        tenantId,
        `${ip}-locked`,
      )).status,
    ).toBe(401);
  });

  it("enforces resend cooldown and request abuse limits", async () => {
    const concurrent = await Promise.all(
      Array.from({ length: 4 }, () =>
        requestPhone(throttlePhone, tenantId, `${ip}-cooldown`),
      ),
    );
    expect(concurrent.filter((response) => response.status === 200)).toHaveLength(1);
    expect(
      concurrent
        .filter((response) => response.status === 429)
        .every((response) => response.body.error === "RESEND_COOLDOWN"),
    ).toBe(true);

    for (let index = 0; index < 20; index += 1) {
      await requestPhone(
        `+1415556${String(index).padStart(4, "0")}`,
        tenantId,
        `${ip}-abuse`,
      );
    }
    const limited = await requestPhone(
      "+14155569999",
      tenantId,
      `${ip}-abuse`,
    );
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("RATE_LIMITED");
  });

  it("fails closed on provider request and verification errors", async () => {
    failStart = true;
    expect(
      (await requestPhone(
        providerFailurePhone,
        tenantId,
        `${ip}-provider-start`,
      )).status,
    ).toBe(503);
    failStart = false;

    await requestPhone(
      providerFailurePhone,
      tenantId,
      `${ip}-provider-check`,
    ).expect(200);
    failCheck = true;
    expect(
      (await verifyPhone(
        providerFailurePhone,
        passwordlessCode,
        tenantId,
        `${ip}-provider-check`,
      )).status,
    ).toBe(503);
    failCheck = false;
  });

  it("does not allow profile PATCH to bypass phone verification", async () => {
    const response = await request(app)
      .patch("/api/me/profile")
      .set("Authorization", `Bearer ${existingToken}`)
      .send({ phone: "+14155550199" });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe("PHONE_VERIFICATION_REQUIRED");
  });

  it("signs up from the app with name, email and phone, and the email never signs in", async () => {
    await requestPhone(appSignupPhone, tenantId, `${ip}-app`).expect(200);
    const verified = await verifyPhone(appSignupPhone, passwordlessCode, tenantId, `${ip}-app`).expect(200);
    const token = verified.body.token as string;
    expect(verified.body.member).toMatchObject({ phone: appSignupPhone, phoneVerified: true, profileComplete: false, email: null });
    const signupEmail = `app-signup-${suffix}@example.test`;
    const profile = await request(app).patch("/api/me/profile").set("Authorization", `Bearer ${token}`)
      .send({ name: "Sam Signup", email: ` ${signupEmail.toUpperCase()} ` }).expect(200);
    expect(profile.body.member).toMatchObject({ name: "Sam Signup", email: signupEmail, profileComplete: true });
    expect((await request(app).patch("/api/me/profile").set("Authorization", `Bearer ${token}`).send({ email: "not-an-email" })).status).toBe(400);
    const me = await request(app).get("/api/me").set("Authorization", `Bearer ${token}`).expect(200);
    expect(me.body.member).toMatchObject({ id: verified.body.member.id, email: signupEmail });
    // The contact email is unverified, so email sign-in with it must not open this account.
    const emailToken = await emailLogin(tenantId, signupEmail, `${ip}-app-email`);
    const emailMember = await request(app).get("/api/me").set("Authorization", `Bearer ${emailToken}`).expect(200);
    expect(emailMember.body.member.id).not.toBe(verified.body.member.id);
  });

});