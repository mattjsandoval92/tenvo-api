import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  authRateLimits,
  memberPhoneChallenges,
  memberSessions,
  members,
  tenants,
} from "@workspace/db/schema";
import { normalizeMemberPhone, tokenHash } from "./member-auth";

const CODE_LIFETIME_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const SESSION_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
// Account and Verify service identifiers come from the environment (Replit Secrets), not the source.
const tenvoTwilioAccountSid = (): string => process.env.TENVO_TWILIO_ACCOUNT_SID ?? "";
const tenvoTwilioVerifyServiceSid = (): string => process.env.TENVO_TWILIO_VERIFY_SERVICE_SID ?? "";
const TWILIO_VERIFY_API = "https://verify.twilio.com/v2";

export type SmsPurpose = "login" | "link";

export type MemberSmsVerifier = {
  start(phone: string, friendlyName?: string): Promise<{ sid?: string }>;
  check(phone: string, code: string): Promise<"approved" | "invalid">;
};

let testVerifier: MemberSmsVerifier | undefined;

/** Test seam. No real provider is called while this is set. */
export function setMemberSmsVerifierForTests(verifier?: MemberSmsVerifier): void {
  testVerifier = verifier;
}

export function isMemberSmsConfigured(): boolean {
  return Boolean(
    testVerifier ||
      (
        process.env.TENVO_TWILIO_API_KEY_SID &&
        process.env.TENVO_TWILIO_API_KEY_SECRET &&
        tenvoTwilioAccountSid() &&
        tenvoTwilioVerifyServiceSid() &&
        process.env.TWILIO_SMS_READY === "true"
      ),
  );
}

function tenvoTwilioAuthorization(): string {
  const keySid = process.env.TENVO_TWILIO_API_KEY_SID;
  const keySecret = process.env.TENVO_TWILIO_API_KEY_SECRET;
  if (!keySid || !keySecret) {
    throw new Error("Tenvo Twilio Verify credentials are not configured");
  }
  return `Basic ${Buffer.from(`${keySid}:${keySecret}`).toString("base64")}`;
}

async function tenvoTwilioRequest(
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  const response = await fetch(`${TWILIO_VERIFY_API}${path}`, {
    ...init,
    headers: {
      Authorization: tenvoTwilioAuthorization(),
      ...(init.headers ?? {}),
    },
  });
  const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(`Twilio Verify request failed (${response.status})`);
  }
  return result;
}

export type TenvoTwilioReadiness =
  | { ready: true; accountMatches: true; serviceMatches: true }
  | {
      ready: false;
      reason: "credentials_missing" | "provider_unavailable" | "account_mismatch" | "service_mismatch";
    };

/**
 * Uses only the restricted Verify service-read permission. It never calls
 * Twilio account-management APIs and never exposes credential values.
 */
export async function checkTenvoTwilioVerifyReadiness(): Promise<TenvoTwilioReadiness> {
  if (
    !process.env.TENVO_TWILIO_API_KEY_SID ||
    !process.env.TENVO_TWILIO_API_KEY_SECRET ||
    !tenvoTwilioAccountSid() ||
    !tenvoTwilioVerifyServiceSid()
  ) {
    return { ready: false, reason: "credentials_missing" };
  }
  try {
    const service = await tenvoTwilioRequest(
      `/Services/${tenvoTwilioVerifyServiceSid()}`,
    );
    if (service.sid !== tenvoTwilioVerifyServiceSid()) {
      return { ready: false, reason: "service_mismatch" };
    }
    if (service.account_sid !== tenvoTwilioAccountSid()) {
      return { ready: false, reason: "account_mismatch" };
    }
    return { ready: true, accountMatches: true, serviceMatches: true };
  } catch {
    return { ready: false, reason: "provider_unavailable" };
  }
}

export function createTenvoTwilioVerifier(): MemberSmsVerifier {
  const request = async (path: string, body: URLSearchParams) => {
    const result = await tenvoTwilioRequest(path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    return result;
  };
  return {
    async start(phone, friendlyName) {
      const result = await request(
        `/Services/${tenvoTwilioVerifyServiceSid()}/Verifications`,
        new URLSearchParams({ To: phone, Channel: "sms" }),
      );
      return { sid: typeof result.sid === "string" ? result.sid : undefined };
    },
    async check(phone, code) {
      const result = await request(
        `/Services/${tenvoTwilioVerifyServiceSid()}/VerificationCheck`,
        new URLSearchParams({ To: phone, Code: code }),
      );
      return result.status === "approved" ? "approved" : "invalid";
    },
  };
}

function verifier(): MemberSmsVerifier {
  return testVerifier ?? createTenvoTwilioVerifier();
}

async function consumeRateLimit(
  scope: string,
  key: string,
  maximum: number,
): Promise<boolean> {
  const now = new Date();
  const windowStartedAt = new Date(now);
  windowStartedAt.setMinutes(0, 0, 0);
  const result = await db
    .insert(authRateLimits)
    .values({ scope, key, windowStartedAt, count: 1 })
    .onConflictDoUpdate({
      target: [
        authRateLimits.scope,
        authRateLimits.key,
        authRateLimits.windowStartedAt,
      ],
      set: { count: sql`${authRateLimits.count} + 1` },
    })
    .returning({ count: authRateLimits.count });
  return (result[0]?.count ?? maximum + 1) <= maximum;
}

export async function requestMemberSmsCode(input: {
  tenantId: string;
  phone: string;
  ip: string;
  purpose: SmsPurpose;
  memberId?: string;
}): Promise<"ok" | "rate_limited" | "cooldown"> {
  if (!isMemberSmsConfigured()) throw new Error("SMS verification unavailable");
  const [phoneAllowed, ipAllowed, tenantAllowed] = await Promise.all([
    consumeRateLimit(
      "member_sms_request_phone",
      `${input.tenantId}:${input.phone}`,
      5,
    ),
    consumeRateLimit("member_sms_request_ip", input.ip, 20),
    consumeRateLimit("member_sms_request_tenant", input.tenantId, 100),
  ]);
  if (!phoneAllowed || !ipAllowed || !tenantAllowed) return "rate_limited";

  return db.transaction(async (tx) => {
    const lockKey = [
      input.tenantId,
      input.phone,
      input.purpose,
      input.memberId ?? "anonymous",
    ].join(":");
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
    );
    const [latest] = await tx
      .select()
      .from(memberPhoneChallenges)
      .where(
        and(
          eq(memberPhoneChallenges.tenantId, input.tenantId),
          eq(memberPhoneChallenges.phone, input.phone),
          eq(memberPhoneChallenges.purpose, input.purpose),
          input.memberId
            ? eq(memberPhoneChallenges.memberId, input.memberId)
            : isNull(memberPhoneChallenges.memberId),
        ),
      )
      .orderBy(desc(memberPhoneChallenges.createdAt))
      .limit(1);
    if (
      latest &&
      latest.createdAt > new Date(Date.now() - RESEND_COOLDOWN_MS)
    ) {
      return "cooldown";
    }

    // Every business's codes are sent under its own name.
    const [tenant] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, input.tenantId)).limit(1);
    const delivery = await verifier().start(input.phone, tenant?.name?.trim() || undefined);
    await tx
      .update(memberPhoneChallenges)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(memberPhoneChallenges.tenantId, input.tenantId),
          eq(memberPhoneChallenges.phone, input.phone),
          eq(memberPhoneChallenges.purpose, input.purpose),
          input.memberId
            ? eq(memberPhoneChallenges.memberId, input.memberId)
            : isNull(memberPhoneChallenges.memberId),
          isNull(memberPhoneChallenges.consumedAt),
        ),
      );
    await tx.insert(memberPhoneChallenges).values({
      tenantId: input.tenantId,
      memberId: input.memberId,
      phone: input.phone,
      purpose: input.purpose,
      providerVerificationSid: delivery.sid,
      expiresAt: new Date(Date.now() + CODE_LIFETIME_MS),
    });
    return "ok";
  });
}

export type VerifySmsResult =
  | { ok: true; token: string; member: typeof members.$inferSelect }
  | { ok: true; member: typeof members.$inferSelect; linked: true }
  | {
      ok: false;
      reason:
        | "invalid"
        | "expired"
        | "rate_limited"
        | "link_required"
        | "phone_in_use";
    };

export async function verifyMemberSmsCode(input: {
  tenantId: string;
  phone: string;
  code: string;
  ip: string;
  purpose: SmsPurpose;
  memberId?: string;
  deviceLabel?: string;
}): Promise<VerifySmsResult> {
  const [phoneAllowed, ipAllowed] = await Promise.all([
    consumeRateLimit(
      "member_sms_verify_phone",
      `${input.tenantId}:${input.phone}`,
      20,
    ),
    consumeRateLimit("member_sms_verify_ip", input.ip, 50),
  ]);
  if (!phoneAllowed || !ipAllowed) return { ok: false, reason: "rate_limited" };

  return db.transaction(async (tx) => {
    const [challenge] = await tx
      .select()
      .from(memberPhoneChallenges)
      .where(
        and(
          eq(memberPhoneChallenges.tenantId, input.tenantId),
          eq(memberPhoneChallenges.phone, input.phone),
          eq(memberPhoneChallenges.purpose, input.purpose),
          input.memberId
            ? eq(memberPhoneChallenges.memberId, input.memberId)
            : isNull(memberPhoneChallenges.memberId),
        ),
      )
      .orderBy(desc(memberPhoneChallenges.createdAt))
      .limit(1)
      .for("update");

    const now = new Date();
    if (
      !challenge ||
      challenge.consumedAt ||
      challenge.expiresAt <= now ||
      challenge.attempts >= MAX_CODE_ATTEMPTS
    ) {
      return { ok: false as const, reason: "expired" as const };
    }

    const status = await verifier().check(input.phone, input.code);
    if (status !== "approved") {
      const attempts = challenge.attempts + 1;
      await tx
        .update(memberPhoneChallenges)
        .set({
          attempts,
          ...(attempts >= MAX_CODE_ATTEMPTS ? { consumedAt: now } : {}),
        })
        .where(eq(memberPhoneChallenges.id, challenge.id));
      return { ok: false as const, reason: "invalid" as const };
    }

    await tx
      .update(memberPhoneChallenges)
      .set({ consumedAt: now })
      .where(
        and(
          eq(memberPhoneChallenges.id, challenge.id),
          isNull(memberPhoneChallenges.consumedAt),
        ),
      );

    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.tenantId}:${input.phone}`}, 0))`,
    );

    if (input.purpose === "link") {
      if (!input.memberId) return { ok: false as const, reason: "invalid" as const };
      const conflict = await tx.execute(sql`
        SELECT id FROM members
        WHERE tenant_id = ${input.tenantId}
          AND id <> ${input.memberId}
          AND phone IS NOT NULL
          AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) =
              right(regexp_replace(${input.phone}, '[^0-9]', '', 'g'), 10)
        LIMIT 1
      `);
      if (conflict.rows.length) {
        return { ok: false as const, reason: "phone_in_use" as const };
      }
      const [member] = await tx
        .update(members)
        .set({
          phone: input.phone,
          phoneVerifiedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(members.id, input.memberId),
            eq(members.tenantId, input.tenantId),
          ),
        )
        .returning();
      if (!member) return { ok: false as const, reason: "invalid" as const };
      return { ok: true as const, linked: true as const, member };
    }

    const verified = await tx.query.members.findFirst({
      where: and(
        eq(members.tenantId, input.tenantId),
        eq(members.phone, input.phone),
        gt(members.phoneVerifiedAt, new Date(0)),
      ),
    });
    let member = verified;
    if (!member) {
      const pendingLink = await tx.query.memberPhoneChallenges.findFirst({
        where: and(
          eq(memberPhoneChallenges.tenantId, input.tenantId),
          eq(memberPhoneChallenges.phone, input.phone),
          eq(memberPhoneChallenges.purpose, "link"),
          gt(memberPhoneChallenges.expiresAt, now),
          isNull(memberPhoneChallenges.consumedAt),
        ),
      });
      if (pendingLink) {
        return { ok: false as const, reason: "link_required" as const };
      }
      const legacyConflict = await tx.execute(sql`
        SELECT id FROM members
        WHERE tenant_id = ${input.tenantId}
          AND phone IS NOT NULL
          AND phone_verified_at IS NULL
          AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) =
              right(regexp_replace(${input.phone}, '[^0-9]', '', 'g'), 10)
        LIMIT 1
      `);
      if (legacyConflict.rows.length) {
        return { ok: false as const, reason: "link_required" as const };
      }
      [member] = await tx
        .insert(members)
        .values({
          tenantId: input.tenantId,
          email: null,
          name: "",
          phone: input.phone,
          phoneVerifiedAt: now,
          memberSince: now,
        })
        .returning();
    }
    const token = randomBytes(32).toString("base64url");
    await tx.insert(memberSessions).values({
      tenantId: input.tenantId,
      memberId: member!.id,
      tokenHash: tokenHash(token),
      expiresAt: new Date(now.getTime() + SESSION_LIFETIME_MS),
      deviceLabel:
        typeof input.deviceLabel === "string"
          ? input.deviceLabel.slice(0, 120)
          : null,
    });
    return { ok: true as const, token, member: member! };
  });
}

export function normalizeSmsPhone(value: unknown): string | undefined {
  return normalizeMemberPhone(value);
}