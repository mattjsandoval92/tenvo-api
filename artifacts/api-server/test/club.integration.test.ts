import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import session from "express-session";
import pinoHttp from "pino-http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { logger } from "../src/lib/logger";
import clubRouter from "../src/routes/club";
import { tokenHash } from "../src/server/member-auth";

const databaseNameIsTestOnly = (() => {
  try {
    return /test/i.test(new URL(process.env.DATABASE_URL ?? "").pathname);
  } catch {
    return false;
  }
})();
const enabled =
  process.env.CLUB_TEST_DATABASE === "true" &&
  process.env.NODE_ENV !== "production" &&
  databaseNameIsTestOnly;
const suffix = randomUUID();
const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];

function testApp(tenantId: string, staffUserId: string) {
  const app = express();
  app.set("trust proxy", 1);
  app.use(pinoHttp({ logger }));
  app.use(express.json());
  app.use(
    session({
      secret: `club-test-${suffix}`,
      resave: false,
      saveUninitialized: false,
    }),
  );
  app.use((req, _res, next) => {
    req.session.staffUserId = staffUserId;
    req.session.staffTenantId = tenantId;
    next();
  });
  app.use(clubRouter);
  return app;
}

describe.skipIf(!enabled)("club member identification and attendance", () => {
  let tenantId = "";
  let otherTenantId = "";
  let rateTenantId = "";
  let capacityTenantId = "";
  let staffId = "";
  let managerId = "";
  let otherStaffId = "";
  let rateStaffId = "";
  let secondRateStaffId = "";
  let memberId = "";
  let secondMemberId = "";
  let foreignMemberId = "";
  let eventId = "";
  let foreignEventId = "";
  let memberToken = "";
  let secondMemberToken = "";
  let foreignMemberToken = "";
  let capacityMemberToken = "";
  let staffApp: express.Express;
  let managerApp: express.Express;
  let otherStaffApp: express.Express;
  let rateStaffApp: express.Express;
  let secondRateStaffApp: express.Express;

  async function createTenant(slug: string): Promise<string> {
    const result = await db.execute(sql`
      INSERT INTO tenants (slug, name, operating_mode)
      VALUES (${slug}, ${slug}, 'club')
      RETURNING id
    `);
    return rows<{ id: string }>(result)[0]!.id;
  }

  async function createMember(
    tenantIdForMember: string,
    name: string,
    email: string,
    phone: string | null = null,
  ): Promise<string> {
    const result = await db.execute(sql`
      INSERT INTO members (tenant_id, name, email, phone)
      VALUES (${tenantIdForMember}, ${name}, ${email}, ${phone})
      RETURNING id
    `);
    return rows<{ id: string }>(result)[0]!.id;
  }

  async function createStaff(
    tenantIdForStaff: string,
    email: string,
  ): Promise<string> {
    const result = await db.execute(sql`
      INSERT INTO staff_users (tenant_id, name, email, role, active)
      VALUES (${tenantIdForStaff}, 'Club test staff', ${email}, 'staff', true)
      RETURNING id
    `);
    return rows<{ id: string }>(result)[0]!.id;
  }

  async function createMemberToken(
    tenantIdForMember: string,
    id: string,
  ): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await db.execute(sql`
      INSERT INTO member_sessions (tenant_id, member_id, token_hash, expires_at)
      VALUES (${tenantIdForMember}, ${id}, ${tokenHash(token)}, now() + interval '1 hour')
    `);
    return token;
  }

  beforeAll(async () => {
    tenantId = await createTenant(`club-test-${suffix}`);
    otherTenantId = await createTenant(`club-other-${suffix}`);
    rateTenantId = await createTenant(`club-rate-${suffix}`);
    capacityTenantId = await createTenant(`club-capacity-${suffix}`);

    staffId = await createStaff(tenantId, `staff-${suffix}@example.test`);
    managerId = await createStaff(tenantId, `manager-${suffix}@example.test`);
    await db.execute(sql`UPDATE staff_users SET role = 'manager' WHERE id = ${managerId}`);
    otherStaffId = await createStaff(
      otherTenantId,
      `other-staff-${suffix}@example.test`,
    );
    rateStaffId = await createStaff(
      rateTenantId,
      `rate-staff-${suffix}@example.test`,
    );
    secondRateStaffId = await createStaff(
      rateTenantId,
      `rate-staff-2-${suffix}@example.test`,
    );

    memberId = await createMember(
      tenantId,
      "Club test member",
      `member-${suffix}@example.test`,
    );
    secondMemberId = await createMember(
      tenantId,
      "Second club member",
      `member-2-${suffix}@example.test`,
    );
    foreignMemberId = await createMember(
      otherTenantId,
      "Foreign club member",
      `foreign-${suffix}@example.test`,
    );
    const ambiguousPhone = `+1415${suffix.replace(/\D/g, "").slice(0, 7)}`;
    await createMember(
      tenantId,
      "Ambiguous phone one",
      `phone-1-${suffix}@example.test`,
      ambiguousPhone,
    );
    await createMember(
      tenantId,
      "Ambiguous phone two",
      `phone-2-${suffix}@example.test`,
      ambiguousPhone,
    );

    memberToken = await createMemberToken(tenantId, memberId);
    secondMemberToken = await createMemberToken(tenantId, secondMemberId);
    foreignMemberToken = await createMemberToken(otherTenantId, foreignMemberId);

    const foreignEvent = await db.execute(sql`
      INSERT INTO events (tenant_id, title, start_at, end_at)
      VALUES (${otherTenantId}, 'Foreign event', now(), now() + interval '1 hour')
      RETURNING id
    `);
    foreignEventId = rows<{ id: string }>(foreignEvent)[0]!.id;
    const event = await db.execute(sql`
      INSERT INTO events (tenant_id, title, start_at, end_at)
      VALUES (${tenantId}, 'Club test event', now(), now() + interval '1 hour')
      RETURNING id
    `);
    eventId = rows<{ id: string }>(event)[0]!.id;

    const plan = await db.execute(sql`
      INSERT INTO plans (
        tenant_id, program, name, price_cents, billing_cadence, active
      )
      VALUES (${tenantId}, 'club', 'Club test paid', 1500, 'monthly', true)
      RETURNING id
    `);
    const planId = rows<{ id: string }>(plan)[0]!.id;
    await db.execute(sql`
      INSERT INTO memberships (
        tenant_id, member_id, plan_id, status, payment_source,
        current_period_start, current_period_end, consecutive_periods
      ) VALUES (
        ${tenantId}, ${memberId}, ${planId}, 'active', 'stripe',
        now() - interval '1 day', now() + interval '1 month', 1
      )
    `);
    const legacyPlan = await db.execute(sql`
      INSERT INTO plans (
        tenant_id, program, name, price_cents, billing_cadence, active
      )
      VALUES (${tenantId}, 'loyalty', 'Legacy loyalty plan', 0, 'monthly', true)
      RETURNING id
    `);
    await db.execute(sql`
      INSERT INTO memberships (
        tenant_id, member_id, plan_id, status, payment_source,
        current_period_start, current_period_end, consecutive_periods
      ) VALUES (
        ${tenantId}, ${memberId}, ${rows<{ id: string }>(legacyPlan)[0]!.id},
        'active', 'comp', now() - interval '1 day', now() + interval '2 months', 1
      )
    `);

    capacityMemberToken = await createMemberToken(
      capacityTenantId,
      await createMember(
        capacityTenantId,
        "Capacity member",
        `capacity-${suffix}@example.test`,
      ),
    );

    // Fill the finite code space with test-only tombstones to exercise the
    // allocator's full-capacity response without touching customer data.
    await db.execute(sql`
      INSERT INTO member_identifiers (tenant_id, lookup_code, qr_token)
      SELECT ${capacityTenantId},
        lpad(code::text, 4, '0'),
        'capacity-test-token-prefix-long-' || code::text
      FROM generate_series(0, 9999) AS series(code)
    `);

    staffApp = testApp(tenantId, staffId);
    managerApp = testApp(tenantId, managerId);
    otherStaffApp = testApp(otherTenantId, otherStaffId);
    rateStaffApp = testApp(rateTenantId, rateStaffId);
    secondRateStaffApp = testApp(rateTenantId, secondRateStaffId);
  }, 30_000);

  afterAll(async () => {
    const tenantIds = [
      tenantId,
      otherTenantId,
      rateTenantId,
      capacityTenantId,
    ].filter(Boolean);
    for (const tenantIdToDelete of tenantIds) {
      await db.execute(
        sql`DELETE FROM tenants WHERE id = ${tenantIdToDelete}`,
      );
    }
  }, 30_000);

  it("allocates stable unique IDs, scopes lookups, and records concurrent attendance once", async () => {
    const [firstId, secondId] = await Promise.all([
      request(staffApp)
        .get("/me/identification")
        .set("Authorization", `Bearer ${memberToken}`)
        .expect(200),
      request(staffApp)
        .get("/me/identification")
        .set("Authorization", `Bearer ${secondMemberToken}`)
        .expect(200),
    ]);
    expect(firstId.body.lookupCode).toMatch(/^\d{4}$/);
    expect(firstId.body.qrToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(firstId.body.qrPayload).toBe(`tenvo:member:${firstId.body.qrToken}`);
    expect(firstId.body.lookupCode).not.toBe(secondId.body.lookupCode);
    expect(firstId.body.member).toEqual({ id: memberId, name: "Club test member" });
    expect(firstId.body.membership.tier).toBe("Club test paid");

    const repeated = await request(staffApp)
      .get("/me/identification")
      .set("Authorization", `Bearer ${memberToken}`)
      .expect(200);
    expect(repeated.body.lookupCode).toBe(firstId.body.lookupCode);
    expect(repeated.body.qrToken).toBe(firstId.body.qrToken);

    const scopedEvents = await request(staffApp)
      .get("/staff/club/events")
      .expect(200);
    expect(scopedEvents.body.events.map((event: { id: string }) => event.id)).toContain(eventId);
    expect(scopedEvents.body.events.map((event: { id: string }) => event.id)).not.toContain(foreignEventId);

    await request(staffApp)
      .post("/staff/club/lookup")
      .send({ code: firstId.body.lookupCode, eventId })
      .expect(200)
      .expect(({ body }) => {
        expect(body.member.id).toBe(memberId);
        expect(body.membership.tier).toBe("Club test paid");
        expect(body.eligible).toBe(true);
        expect(body.alreadyCheckedIn).toBe(false);
        expect(body).not.toHaveProperty("qrToken");
      });
    await request(staffApp)
      .post("/staff/club/lookup")
      .send({ qrToken: firstId.body.qrPayload })
      .expect(200)
      .expect(({ body }) => {
        expect(body.member).toEqual({ id: memberId, name: "Club test member" });
      });
    await request(staffApp)
      .post("/staff/club/lookup")
      .send({ code: firstId.body.lookupCode })
      .expect(200);
    await request(staffApp)
      .post("/staff/club/lookup")
      .send({ phone: "+14155550123" })
      .expect(404);

    const ambiguousPhone = `+1415${suffix.replace(/\D/g, "").slice(0, 7)}`;
    await request(staffApp)
      .post("/staff/club/lookup")
      .send({ phone: ambiguousPhone })
      .expect(409);
    await request(staffApp)
      .post("/staff/club/lookup")
      .send({ code: firstId.body.lookupCode, qrToken: firstId.body.qrToken })
      .expect(400);
    await request(staffApp)
      .post("/staff/club/lookup")
      .send({ qrToken: `tenvo:other:${firstId.body.qrToken}` })
      .expect(400);

    await request(staffApp)
      .post("/staff/club/lookup")
      .send({ code: firstId.body.lookupCode })
      .set("X-Forwarded-For", "198.51.100.15")
      .expect(200);
    const crossTenantToken = await request(otherStaffApp)
      .get("/me/identification")
      .set("Authorization", `Bearer ${foreignMemberToken}`)
      .expect(200);
    await request(staffApp)
      .post("/staff/club/lookup")
      .send({ code: crossTenantToken.body.lookupCode })
      .expect(404);
    await request(staffApp)
      .post("/staff/club/check-ins")
      .send({ eventId: foreignEventId, memberId, confirm: true })
      .expect(404);
    await request(staffApp)
      .post("/staff/club/check-ins")
      .send({ eventId, memberId: foreignMemberId, confirm: true })
      .expect(404);

    const [checkIn1, checkIn2] = await Promise.all([
      request(staffApp)
        .post("/staff/club/check-ins")
        .send({ eventId, memberId, confirm: true }),
      request(staffApp)
        .post("/staff/club/check-ins")
        .send({ eventId, memberId, confirm: true }),
    ]);
    expect([checkIn1.status, checkIn2.status]).toEqual([200, 200]);
    expect([checkIn1.body.duplicate, checkIn2.body.duplicate].sort()).toEqual([
      false,
      true,
    ]);
    const persisted = await db.execute(sql`
      SELECT count(*)::int AS count
      FROM club_check_ins
      WHERE tenant_id = ${tenantId} AND event_id = ${eventId} AND member_id = ${memberId}
    `);
    expect(rows<{ count: number }>(persisted)[0]!.count).toBe(1);

    await request(staffApp)
      .get("/admin/club/attendance")
      .query({ eventId })
      .expect(403);
    await request(managerApp)
      .get("/admin/club/attendance")
      .query({ eventId })
      .expect(200)
      .expect(({ body }) => {
        expect(body.total).toBe(1);
        expect(body.attendance[0]).toMatchObject({
          eventId,
          memberId,
          staffUserId: staffId,
          staffName: "Club test staff",
        });
      });
  }, 30_000);

  it("reports exhausted member-code capacity and enforces both database rate-limit scopes", async () => {
    await request(testApp(capacityTenantId, await createStaff(
      capacityTenantId,
      `capacity-staff-${suffix}@example.test`,
    )))
      .get("/me/identification")
      .set("Authorization", `Bearer ${capacityMemberToken}`)
      .expect(409)
      .expect(({ body }) => {
        expect(body.error).toBe("MEMBER_CODE_CAPACITY_EXHAUSTED");
      });

    const ip = "198.51.100.77";
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await request(rateStaffApp)
        .post("/staff/club/lookup")
        .set("X-Forwarded-For", ip)
        .send({ code: "9999" })
        .expect(404);
    }
    await request(rateStaffApp)
      .post("/staff/club/lookup")
      .set("X-Forwarded-For", ip)
      .send({ code: "9999" })
      .expect(429);

    // Different staff is still limited by the tenant+IP counter; the original
    // staff is also blocked from a new IP by the tenant+staff counter.
    await request(secondRateStaffApp)
      .post("/staff/club/lookup")
      .set("X-Forwarded-For", ip)
      .send({ code: "9999" })
      .expect(429);
    await request(rateStaffApp)
      .post("/staff/club/lookup")
      .set("X-Forwarded-For", "198.51.100.78")
      .send({ code: "9999" })
      .expect(429);
  }, 30_000);
});