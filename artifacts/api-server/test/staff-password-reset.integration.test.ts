import { createHash, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  authRateLimits,
  staffPasswordResetTokens,
  staffUsers,
  tenants,
} from "@workspace/db/schema";
import app from "../src/app";
import {
  setStaffPasswordResetMailerForTests,
  staffPasswordResetTokenHash,
} from "../src/server/staff-password-reset";

const suffix = randomUUID();
const currentPassword = `Current-password-${suffix}!`;
const newPassword = `New-password-${suffix}!`;
const addresses = {
  primary: `reset-primary-${suffix}@example.test`,
  expiry: `reset-expiry-${suffix}@example.test`,
  inactive: `reset-inactive-${suffix}@example.test`,
  unknown: `reset-unknown-${suffix}@example.test`,
  limited: `reset-limited-${suffix}@example.test`,
  unavailableUnknown: `reset-unavailable-${suffix}@example.test`,
  providerFailure: `reset-provider-failure-${suffix}@example.test`,
  providerFailureUnknown: `reset-provider-unknown-${suffix}@example.test`,
  concurrent: `reset-concurrent-${suffix}@example.test`,
};
const ips = {
  primary: "198.51.100.41",
  unknown: "198.51.100.42",
  expiry: "198.51.100.43",
  inactive: "198.51.100.44",
  limited: "198.51.100.45",
  unavailable: "198.51.100.46",
  providerKnown: "198.51.100.47",
  providerUnknown: "198.51.100.48",
  confirmLimited: "198.51.100.49",
  concurrentFirst: "198.51.100.50",
  concurrentSecond: "198.51.100.51",
  confirmPrimary: "198.51.100.52",
  confirmExpired: "198.51.100.53",
  confirmInvalid: "198.51.100.54",
};
const capturedResetUrls = new Map<string, string>();
let tenantId = "";
let primaryStaffId = "";
let expiryStaffId = "";
let providerFailureStaffId = "";

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function tokenFromResetUrl(url: string): string {
  const hashValue = new URL(url).hash;
  const query = hashValue.split("?")[1] ?? "";
  const token = new URLSearchParams(query).get("token");
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  return token!;
}

function requestReset(address: string, ip: string) {
  return request(app)
    .post("/api/staff/password-reset/request")
    .set("X-Forwarded-For", ip)
    .send({ email: address });
}

describe("staff password reset", () => {
  beforeAll(async () => {
    setStaffPasswordResetMailerForTests({
      async sendReset(address, resetUrl) {
        capturedResetUrls.set(address, resetUrl);
      },
    });

    const passwordHash = await bcrypt.hash(currentPassword, 12);
    const [tenant] = await db
      .insert(tenants)
      .values({ slug: `staff-reset-${suffix}`, name: "Staff Reset Test" })
      .returning({ id: tenants.id });
    tenantId = tenant!.id;
    const rows = await db
      .insert(staffUsers)
      .values([
        {
          tenantId,
          email: addresses.primary,
          passwordHash,
          name: "Reset Primary",
          role: "owner",
        },
        {
          tenantId,
          email: addresses.expiry,
          passwordHash,
          name: "Reset Expiry",
          role: "manager",
        },
        {
          tenantId,
          email: addresses.inactive,
          passwordHash,
          name: "Reset Inactive",
          role: "staff",
          active: false,
        },
        {
          tenantId,
          email: addresses.providerFailure,
          passwordHash,
          name: "Reset Provider Failure",
          role: "staff",
        },
        {
          tenantId,
          email: addresses.concurrent,
          passwordHash,
          name: "Reset Concurrent",
          role: "staff",
        },
      ])
      .returning({ id: staffUsers.id, email: staffUsers.email });
    primaryStaffId = rows.find((row) => row.email === addresses.primary)!.id;
    expiryStaffId = rows.find((row) => row.email === addresses.expiry)!.id;
    providerFailureStaffId = rows.find(
      (row) => row.email === addresses.providerFailure,
    )!.id;
  });

  afterAll(async () => {
    setStaffPasswordResetMailerForTests();
    await db.execute(sql`
      DELETE FROM staff_sessions
      WHERE sess->>'staffUserId' IN (
        ${primaryStaffId},
        ${expiryStaffId},
        ${providerFailureStaffId}
      )
    `);
    const cleanupKeys = [
      ...Object.values(addresses).map(hash),
      ...Object.values(ips).map(hash),
    ];
    await db
      .delete(authRateLimits)
      .where(inArray(authRateLimits.key, cleanupKeys));
    await db.delete(tenants).where(eq(tenants.id, tenantId));
  });

  it("returns the same response for registered and unknown email addresses", async () => {
    const known = await requestReset(addresses.primary, ips.primary).expect(200);
    const unknown = await requestReset(addresses.unknown, ips.unknown).expect(200);

    expect(known.text).toBe('{"status":"ok"}');
    expect(unknown.text).toBe(known.text);
    expect(capturedResetUrls.has(addresses.primary)).toBe(true);
    expect(capturedResetUrls.has(addresses.unknown)).toBe(false);
  });

  it("resets once, invalidates every existing staff session, and requires the new password", async () => {
    const firstSession = request.agent(app);
    const secondSession = request.agent(app);
    for (const agent of [firstSession, secondSession]) {
      await agent
        .post("/api/staff/login")
        .send({ email: addresses.primary, password: currentPassword })
        .expect(200);
      await agent.get("/api/staff/me").expect(200);
    }

    const token = tokenFromResetUrl(capturedResetUrls.get(addresses.primary)!);
    await request(app)
      .post("/api/staff/password-reset/confirm")
      .set("X-Forwarded-For", ips.confirmPrimary)
      .send({ token, password: newPassword })
      .expect(200, { status: "ok" });

    await firstSession.get("/api/staff/me").expect(401);
    await secondSession.get("/api/staff/me").expect(401);
    await request(app)
      .post("/api/staff/login")
      .send({ email: addresses.primary, password: currentPassword })
      .expect(401);
    await request(app)
      .post("/api/staff/login")
      .send({ email: addresses.primary, password: newPassword })
      .expect(200);

    const reused = await request(app)
      .post("/api/staff/password-reset/confirm")
      .set("X-Forwarded-For", ips.confirmPrimary)
      .send({ token, password: `Another-${newPassword}` })
      .expect(410);
    expect(reused.body.error).toBe("RESET_LINK_USED");
  });

  it("rejects an expired link without changing the password", async () => {
    await requestReset(addresses.expiry, ips.expiry).expect(200);
    const token = tokenFromResetUrl(capturedResetUrls.get(addresses.expiry)!);
    await db
      .update(staffPasswordResetTokens)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(
        eq(
          staffPasswordResetTokens.tokenHash,
          staffPasswordResetTokenHash(token),
        ),
      );

    const expired = await request(app)
      .post("/api/staff/password-reset/confirm")
      .set("X-Forwarded-For", ips.confirmExpired)
      .send({ token, password: newPassword })
      .expect(410);
    expect(expired.body.error).toBe("RESET_LINK_EXPIRED");
    await request(app)
      .post("/api/staff/login")
      .send({ email: addresses.expiry, password: currentPassword })
      .expect(200);
  });

  it("rejects invalid reset tokens", async () => {
    const invalid = await request(app)
      .post("/api/staff/password-reset/confirm")
      .set("X-Forwarded-For", ips.confirmInvalid)
      .send({
        token: "A".repeat(43),
        password: newPassword,
      })
      .expect(400);
    expect(invalid.body.error).toBe("RESET_LINK_INVALID");
  });

  it("rate limits confirmation attempts before expensive password hashing", async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const invalid = await request(app)
        .post("/api/staff/password-reset/confirm")
        .set("X-Forwarded-For", ips.confirmLimited)
        .send({
          token: "B".repeat(43),
          password: newPassword,
        })
        .expect(400);
      expect(invalid.body.error).toBe("RESET_LINK_INVALID");
    }
    const limited = await request(app)
      .post("/api/staff/password-reset/confirm")
      .set("X-Forwarded-For", ips.confirmLimited)
      .send({
        token: "B".repeat(43),
        password: newPassword,
      })
      .expect(429);
    expect(limited.body.error).toBe("RATE_LIMITED");
  });

  it("does not send reset links for inactive accounts", async () => {
    const response = await requestReset(
      addresses.inactive,
      ips.inactive,
    ).expect(200);
    expect(response.text).toBe('{"status":"ok"}');
    expect(capturedResetUrls.has(addresses.inactive)).toBe(false);
  });

  it("rate limits repeated reset requests without revealing account status", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await requestReset(addresses.limited, ips.limited).expect(200);
    }
    const limited = await requestReset(
      addresses.limited,
      ips.limited,
    ).expect(429);
    expect(limited.body.error).toBe("RATE_LIMITED");
    expect(capturedResetUrls.has(addresses.limited)).toBe(false);
  });

  it("reports unavailable email delivery for both known and unknown accounts", async () => {
    const resendKey = process.env.RESEND_API_KEY;
    const mailFrom = process.env.MAIL_FROM;
    setStaffPasswordResetMailerForTests();
    delete process.env.RESEND_API_KEY;
    delete process.env.MAIL_FROM;
    try {
      const known = await requestReset(
        addresses.primary,
        ips.unavailable,
      ).expect(503);
      const unknown = await requestReset(
        addresses.unavailableUnknown,
        ips.unavailable,
      ).expect(503);
      expect(known.body.error).toBe("EMAIL_DELIVERY_UNAVAILABLE");
      expect(unknown.body).toEqual(known.body);
    } finally {
      if (resendKey !== undefined) process.env.RESEND_API_KEY = resendKey;
      if (mailFrom !== undefined) process.env.MAIL_FROM = mailFrom;
      setStaffPasswordResetMailerForTests({
        async sendReset(address, resetUrl) {
          capturedResetUrls.set(address, resetUrl);
        },
      });
    }
  });

  it("keeps the newest link valid when email deliveries finish out of order", async () => {
    const releases: Array<() => void> = [];
    const gates = [0, 1].map(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const tokens: string[] = [];
    let deliveryIndex = 0;
    setStaffPasswordResetMailerForTests({
      async sendReset(_address, resetUrl) {
        const index = deliveryIndex++;
        tokens[index] = tokenFromResetUrl(resetUrl);
        await gates[index];
      },
    });

    try {
      await requestReset(
        addresses.concurrent,
        ips.concurrentFirst,
      ).expect(200);
      await requestReset(
        addresses.concurrent,
        ips.concurrentSecond,
      ).expect(200);
      expect(tokens).toHaveLength(2);

      releases[1]!();
      await new Promise((resolve) => setTimeout(resolve, 50));
      releases[0]!();
      await new Promise((resolve) => setTimeout(resolve, 50));

      const [first, second] = await Promise.all(
        tokens.map((token) =>
          db.query.staffPasswordResetTokens.findFirst({
            where: eq(
              staffPasswordResetTokens.tokenHash,
              staffPasswordResetTokenHash(token),
            ),
          }),
        ),
      );
      expect(first?.consumedAt).toBeInstanceOf(Date);
      expect(second?.consumedAt).toBeNull();
    } finally {
      releases.forEach((release) => release());
      setStaffPasswordResetMailerForTests({
        async sendReset(address, resetUrl) {
          capturedResetUrls.set(address, resetUrl);
        },
      });
    }
  });

  it("keeps configured provider failures indistinguishable and off the response path", async () => {
    let releaseDelivery!: () => void;
    const deliveryGate = new Promise<void>((resolve) => {
      releaseDelivery = resolve;
    });
    let failedToken = "";
    setStaffPasswordResetMailerForTests({
      async sendReset(_address, resetUrl) {
        failedToken = tokenFromResetUrl(resetUrl);
        await deliveryGate;
        throw new Error("Synthetic provider rejection");
      },
    });

    try {
      const known = await Promise.race([
        requestReset(addresses.providerFailure, ips.providerKnown),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Reset response waited for email provider")),
            750,
          ),
        ),
      ]);
      const unknown = await requestReset(
        addresses.providerFailureUnknown,
        ips.providerUnknown,
      );
      expect(known.status).toBe(200);
      expect(unknown.status).toBe(200);
      expect(known.text).toBe(unknown.text);
    } finally {
      releaseDelivery();
    }

    expect(failedToken).not.toBe("");
    let tokenStillExists = true;
    for (let attempt = 0; attempt < 20 && tokenStillExists; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const row = await db.query.staffPasswordResetTokens.findFirst({
        where: eq(
          staffPasswordResetTokens.tokenHash,
          staffPasswordResetTokenHash(failedToken),
        ),
      });
      tokenStillExists = Boolean(row);
    }
    expect(tokenStillExists).toBe(false);
  });
});