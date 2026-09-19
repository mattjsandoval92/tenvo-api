import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, like, or } from "drizzle-orm";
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
const ip = `192.0.2.${(Number.parseInt(suffix.slice(0, 2), 16) % 200) + 1}`;

describe.skipIf(!enabled)("member SMS verification", () => {
  let tenantId = "";
  let otherTenantId = "";
  let existingMemberId = "";
  let existingToken = "";
  let failStart = false;
  let failCheck = false;
  const emailCodes = new Map<string, string>();

  const smsVerifier: MemberSmsVerifier = {
    async start() {
      if (failStart) throw new Error("synthetic provider start failure");
      return { sid: `VE${randomUUID().replaceAll("-", "")}` };
    },
    async check(_phone, code) {
      if (failCheck) throw new Error("synthetic provider check failure");
      return code === passwordlessCode ? "approved" : "invalid";
    },
  };

  async function emailLogin(): Promise<string> {
    await request(app)
      .post("/api/auth/request-code")
      .set("X-Tenant-Id", tenantId)
      .set("X-Forwarded-For", `${ip}-email`)
      .send({ email })
      .expect(200);
    const code = emailCodes.get(email);
    expect(code).toMatch(/^\d{6}$/);
    const response = await request(app)
      .post("/api/auth/verify-code")
      .set("X-Tenant-Id", tenantId)
      .send({ email, code })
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
});