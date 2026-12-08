import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, like } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  authRateLimits,
  members,
  tenants,
} from "@workspace/db/schema";
import app, { isCorsOriginAllowed } from "../src/app";
import { setMemberMailerForTests } from "../src/server/member-auth";

const suffix = randomUUID();
const tenantOne = { slug: `auth-one-${suffix}`, name: "Auth One" };
const tenantTwo = { slug: `auth-two-${suffix}`, name: "Auth Two" };
const testIp = `198.51.100.${(Number.parseInt(suffix.slice(0, 2), 16) % 254) + 1}`;
const echoTestIp = `203.0.113.${(Number.parseInt(suffix.slice(2, 4), 16) % 254) + 1}`;
let tenantOneId = "";
let tenantTwoId = "";
const capturedCodes = new Map<string, string>();

function email(label: string): string {
  return `${label}-${suffix}@example.test`;
}

async function codeFor(tenantId: string, address: string): Promise<string> {
  const response = await request(app)
    .post("/api/auth/request-code")
    .set("X-Tenant-Id", tenantId)
    .set("X-Forwarded-For", testIp)
    .send({ email: address });
  expect(response.status).toBe(200);
  const code = capturedCodes.get(address);
  expect(code).toMatch(/^\d{6}$/);
  return code!;
}

async function memberToken(tenantId: string, address: string): Promise<string> {
  const code = await codeFor(tenantId, address);
  const response = await request(app)
    .post("/api/auth/verify-code")
    .set("X-Tenant-Id", tenantId)
    .send({ email: address, code });
  expect(response.status).toBe(200);
  return response.body.token as string;
}

describe("member authentication tenant isolation", () => {
  beforeAll(async () => {
    setMemberMailerForTests({
      async sendCode(address, code) {
        capturedCodes.set(address, code);
      },
    });
    const [firstTenant] = await db.insert(tenants).values(tenantOne).returning({ id: tenants.id });
    const [secondTenant] = await db.insert(tenants).values(tenantTwo).returning({ id: tenants.id });
    tenantOneId = firstTenant!.id;
    tenantTwoId = secondTenant!.id;
    await db.insert(members).values([
      { tenantId: tenantOneId, email: email("one-a"), name: "One A" },
      { tenantId: tenantOneId, email: email("one-b"), name: "One B" },
      { tenantId: tenantTwoId, email: email("two-b"), name: "Two B" },
    ]);
  });

  afterAll(async () => {
    setMemberMailerForTests();
    await db.delete(authRateLimits).where(like(authRateLimits.key, `%${suffix}%`));
    await db.delete(authRateLimits).where(eq(authRateLimits.key, testIp));
    await db.delete(authRateLimits).where(eq(authRateLimits.key, echoTestIp));
    await db.delete(tenants).where(eq(tenants.id, tenantOneId));
    await db.delete(tenants).where(eq(tenants.id, tenantTwoId));
  });

  it("prevents member A from reading member B in the same tenant", async () => {
    const token = await memberToken(tenantOneId, email("one-a"));
    const target = await db.query.members.findFirst({
      where: and(eq(members.tenantId, tenantOneId), eq(members.email, email("one-b"))),
    });
    const response = await request(app)
      .get(`/api/members/${target!.id}`)
      .set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(403);
  });

  it("prevents member A from reading member B in another tenant", async () => {
    const token = await memberToken(tenantOneId, email("one-a"));
    const target = await db.query.members.findFirst({
      where: and(eq(members.tenantId, tenantTwoId), eq(members.email, email("two-b"))),
    });
    const response = await request(app)
      .get(`/api/members/${target!.id}`)
      .set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(403);
  });

  it("resolves an active tenant from a slug header", async () => {
    const response = await request(app)
      .post("/api/auth/request-code")
      .set("X-Tenant-Id", tenantOne.slug)
      .set("X-Forwarded-For", testIp)
      .send({ email: email("slug-header") });
    expect(response.status).toBe(200);
    expect(capturedCodes.get(email("slug-header"))).toMatch(/^\d{6}$/);
  });

  it("resolves an active tenant from a UUID header", async () => {
    const response = await request(app)
      .post("/api/auth/request-code")
      .set("X-Tenant-Id", tenantOneId)
      .set("X-Forwarded-For", testIp)
      .send({ email: email("uuid-header") });
    expect(response.status).toBe(200);
    expect(capturedCodes.get(email("uuid-header"))).toMatch(/^\d{6}$/);
  });

  it("supports UUID or slug in the tenantId query parameter", async () => {
    const slugResponse = await request(app)
      .post(`/api/auth/request-code?tenantId=${tenantOne.slug}`)
      .set("X-Forwarded-For", testIp)
      .send({ email: email("slug-query") });
    const uuidResponse = await request(app)
      .post(`/api/auth/request-code?tenantId=${tenantOneId}`)
      .set("X-Forwarded-For", testIp)
      .send({ email: email("uuid-query") });
    expect(slugResponse.status).toBe(200);
    expect(uuidResponse.status).toBe(200);
  });

  it("returns 400 rather than 500 for an unknown tenant selector", async () => {
    const response = await request(app)
      .post("/api/auth/request-code")
      .set("X-Tenant-Id", `unknown-${suffix}`)
      .send({ email: email("unknown-tenant") });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: "TENANT_REQUIRED",
      message: "A resolvable active tenant is required. Provide an authenticated tenant, X-Tenant-Id, or tenantId.",
    });
  });

  it("ignores conflicting tenant header and query for a bearer session", async () => {
    const token = await memberToken(tenantOneId, email("one-a"));
    const response = await request(app)
      .get(`/api/me?tenantId=${tenantTwo.slug}`)
      .set("Authorization", `Bearer ${token}`)
      .set("X-Tenant-Id", tenantTwo.slug);
    expect(response.status).toBe(200);
    expect(response.body.member.email).toBe(email("one-a"));
    expect(Number.isFinite(Date.parse(response.body.member.createdAt))).toBe(true);
  });

  it("makes a code unusable after six incorrect attempts", async () => {
    const address = email("locked");
    const validCode = await codeFor(tenantOneId, address);
    const invalidCode = validCode === "000000" ? "999999" : "000000";
    const wrongAttempts = await Promise.all(
      Array.from({ length: 6 }, () =>
        request(app)
          .post("/api/auth/verify-code")
          .set("X-Tenant-Id", tenantOneId)
          .send({ email: address, code: invalidCode }),
      ),
    );
    expect(wrongAttempts.every((response) => response.status === 401)).toBe(true);
    const rejected = await request(app)
      .post("/api/auth/verify-code")
      .set("X-Tenant-Id", tenantOneId)
      .send({ email: address, code: validCode });
    expect(rejected.status).toBe(401);

    const freshCode = await codeFor(tenantOneId, address);
    const validAttempts = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(app)
          .post("/api/auth/verify-code")
          .set("X-Tenant-Id", tenantOneId)
          .send({ email: address, code: freshCode }),
      ),
    );
    expect(validAttempts.filter((response) => response.status === 200)).toHaveLength(1);
    expect(validAttempts.filter((response) => response.status === 401)).toHaveLength(3);
  });

  it("returns byte-identical request-code responses for real and fake members", async () => {
    const real = await request(app)
      .post("/api/auth/request-code")
      .set("X-Tenant-Id", tenantOneId)
      .set("X-Forwarded-For", testIp)
      .send({ email: email("one-a") });
    const fake = await request(app)
      .post("/api/auth/request-code")
      .set("X-Tenant-Id", tenantOneId)
      .set("X-Forwarded-For", testIp)
      .send({ email: email("not-a-member") });
    expect(real.status).toBe(200);
    expect(fake.status).toBe(200);
    expect(real.text).toBe(fake.text);
  });

  it("echoes a code only when the development-only switch is enabled", async () => {
    const previousEcho = process.env.DEV_ECHO_AUTH_CODE;
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.DEV_ECHO_AUTH_CODE = "true";
    process.env.NODE_ENV = "development";
    try {
      const response = await request(app)
        .post("/api/auth/request-code")
        .set("X-Tenant-Id", tenantOneId)
        .set("X-Forwarded-For", echoTestIp)
        .send({ email: email("echo") });
      expect(response.status).toBe(200);
      expect(response.body.status).toBe("ok");
      expect(response.body.code).toMatch(/^\d{6}$/);
    } finally {
      if (previousEcho === undefined) delete process.env.DEV_ECHO_AUTH_CODE;
      else process.env.DEV_ECHO_AUTH_CODE = previousEcho;
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it("keeps SMS hidden when a Verify service exists but provider readiness is not approved", async () => {
    const previousServiceSid = process.env.TWILIO_VERIFY_SERVICE_SID;
    const previousReady = process.env.TWILIO_SMS_READY;
    process.env.TWILIO_VERIFY_SERVICE_SID = "VA_test_service";
    delete process.env.TWILIO_SMS_READY;
    try {
      const methods = await request(app)
        .get("/api/auth/methods")
        .set("X-Tenant-Id", tenantOneId);
      expect(methods.status).toBe(200);
      expect(methods.body).toEqual({
        email: { available: true },
        sms: { available: false },
      });

      const requestCode = await request(app)
        .post("/api/auth/phone/request-code")
        .set("X-Tenant-Id", tenantOneId)
        .send({ phone: "+14155550199" });
      expect(requestCode.status).toBe(503);
      expect(requestCode.body.error).toBe("SMS_NOT_CONFIGURED");
    } finally {
      if (previousServiceSid === undefined) delete process.env.TWILIO_VERIFY_SERVICE_SID;
      else process.env.TWILIO_VERIFY_SERVICE_SID = previousServiceSid;
      if (previousReady === undefined) delete process.env.TWILIO_SMS_READY;
      else process.env.TWILIO_SMS_READY = previousReady;
    }
  });

  it("mounts public slug resolution only on the public tenant route", async () => {
    const publicResponse = await request(app).get(`/api/tenant/${tenantOne.slug}`);
    expect(publicResponse.status).toBe(200);
    expect(publicResponse.headers["access-control-allow-origin"]).toBeUndefined();

    const expoOrigin = "https://anything.expo.janeway.replit.dev";
    expect(isCorsOriginAllowed("https://project.exp.direct", "development")).toBe(true);
    expect(isCorsOriginAllowed("exp://192.0.2.1:8081", "development")).toBe(true);
    expect(isCorsOriginAllowed("http://localhost:8081", "development")).toBe(true);
    expect(isCorsOriginAllowed("https://x.expo.janeway.replit.dev", "production", true)).toBe(true);
    expect(isCorsOriginAllowed("https://project.exp.direct", "production", true)).toBe(true);
    expect(isCorsOriginAllowed("exp://192.0.2.1:8081", "production", true)).toBe(true);
    expect(isCorsOriginAllowed("http://localhost:8081", "production", true)).toBe(true);
    const previousReplitDevDomain = process.env.REPLIT_DEV_DOMAIN;
    process.env.REPLIT_DEV_DOMAIN = "tenvo-preview.example.replit.dev";
    try {
      expect(
        isCorsOriginAllowed(
          "https://tenvo-preview.example.replit.dev",
          "development",
        ),
      ).toBe(true);
      expect(
        isCorsOriginAllowed(
          "https://untrusted.example.replit.dev",
          "development",
        ),
      ).toBe(false);
    } finally {
      if (previousReplitDevDomain === undefined) {
        delete process.env.REPLIT_DEV_DOMAIN;
      } else {
        process.env.REPLIT_DEV_DOMAIN = previousReplitDevDomain;
      }
    }
    const expoResponse = await request(app)
      .get(`/api/tenant/${tenantOne.slug}`)
      .set("Origin", expoOrigin);
    expect(expoResponse.status).toBe(200);
    expect(expoResponse.headers["access-control-allow-origin"]).toBe(expoOrigin);

    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const productionResponse = await request(app)
        .get(`/api/tenant/${tenantOne.slug}`)
        .set("Origin", expoOrigin);
      expect(productionResponse.status).toBe(403);
      expect(productionResponse.body.error).toBe("CORS_ORIGIN_NOT_ALLOWED");
    } finally {
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnv;
      }
    }

    const token = await memberToken(tenantOneId, email("one-a"));
    const authenticatedResponse = await request(app)
      .get(`/api/me?slug=${tenantTwo.slug}&tenantId=${tenantTwoId}`)
      .set("Authorization", `Bearer ${token}`)
      .set("X-Tenant-Id", tenantTwoId);
    expect(authenticatedResponse.status).toBe(200);
    expect(authenticatedResponse.body.member.email).toBe(email("one-a"));
  });
});