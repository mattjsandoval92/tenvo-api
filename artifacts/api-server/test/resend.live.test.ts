import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { authRateLimits, memberAuthCodes, memberSessions, members, tenants } from "@workspace/db/schema";
import app from "../src/app";

const recipient = process.env.LIVE_RESEND_RECIPIENT!;
const tenantSlug = `resend-live-${randomUUID()}`;
let tenantId = "";
let memberId = "";

describe("live Resend member authentication", () => {
  beforeAll(async () => {
    const [tenant] = await db.insert(tenants).values({ slug: tenantSlug, name: "Resend live check" }).returning();
    tenantId = tenant!.id;
  });

  afterAll(async () => {
    if (memberId) await db.delete(memberSessions).where(eq(memberSessions.memberId, memberId));
    if (tenantId) {
      await db.delete(memberAuthCodes).where(eq(memberAuthCodes.tenantId, tenantId));
      await db.delete(authRateLimits).where(eq(authRateLimits.key, `${tenantId}:${recipient}`));
      await db.delete(tenants).where(eq(tenants.id, tenantId));
    }
  });

  it("sends a real code and accepts it without printing the code", async () => {
    const send = await request(app)
      .post("/api/auth/request-code")
      .set("X-Tenant-Id", tenantId)
      .set("X-Forwarded-For", "203.0.113.240")
      .send({ email: recipient });

    expect(send.status).toBe(200);
    expect(send.body.code).toMatch(/^\d{6}$/);
    expect(send.body.delivery?.id).toBeTypeOf("string");
    console.log({ rawResendSendResponse: send.body.delivery });

    const verify = await request(app)
      .post("/api/auth/verify-code")
      .set("X-Tenant-Id", tenantId)
      .send({ email: recipient, code: send.body.code });

    expect(verify.status).toBe(200);
    expect(verify.body.token).toBeTypeOf("string");
    expect(verify.body.member.email).toBe(recipient);
    memberId = verify.body.member.id;
    console.log({ verifyCode: { status: verify.status, accepted: true, memberEmail: verify.body.member.email } });
  });
});