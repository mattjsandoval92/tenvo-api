import { createHash, randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  authRateLimits,
  memberAuthCodes,
  memberSessions,
  members,
} from "@workspace/db/schema";

const CODE_LIFETIME_MS = 10 * 60 * 1000;
const SESSION_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

export type MemberMailer = {
  sendCode(email: string, code: string): Promise<unknown>;
};

let testMailer: MemberMailer | undefined;

/** Test seam; production always uses SMTP environment configuration. */
export function setMemberMailerForTests(mailer?: MemberMailer): void {
  testMailer = mailer;
}

export function isDevEchoAuthCodeEnabled(): boolean {
  return process.env.DEV_ECHO_AUTH_CODE === "true" && process.env.NODE_ENV !== "production";
}

type ResendSendResponse = {
  id?: string;
  message?: string;
  name?: string;
};

function resendMailer(): MemberMailer {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!apiKey || !from) {
    throw new Error("Resend email delivery is not configured");
  }
  return {
    async sendCode(email, code) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject: "Your Tenvo sign-in code",
          text: `Your sign-in code is ${code}. It expires in 10 minutes.`,
        }),
      });
      const result = (await response.json()) as ResendSendResponse;
      if (!response.ok || !result.id) {
        throw new Error(`Resend rejected the email request (${response.status}): ${result.message ?? result.name ?? "unknown error"}`);
      }
      return result;
    },
  };
}

function mailer(): MemberMailer {
  return testMailer ?? resendMailer();
}

export function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
}

/** Store member phones in one unambiguous North American E.164 form. */
export function normalizeMemberPhone(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (!raw || !/^[+\d\s().-]+$/.test(raw)) return undefined;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return undefined;
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function clientIp(ip: string | undefined): string {
  return ip || "unknown";
}

async function consumeRateLimit(scope: string, key: string, maximum: number): Promise<boolean> {
  const now = new Date();
  const windowStartedAt = new Date(now);
  windowStartedAt.setMinutes(0, 0, 0);
  const result = await db
    .insert(authRateLimits)
    .values({ scope, key, windowStartedAt, count: 1 })
    .onConflictDoUpdate({
      target: [authRateLimits.scope, authRateLimits.key, authRateLimits.windowStartedAt],
      set: { count: sql`${authRateLimits.count} + 1` },
    })
    .returning({ count: authRateLimits.count });
  return (result[0]?.count ?? maximum + 1) <= maximum;
}

export async function requestMemberCode(
  tenantId: string,
  email: string,
  ip: string,
): Promise<{ outcome: "ok" | "rate_limited"; code?: string; delivery?: unknown }> {
  const [emailAllowed, ipAllowed] = await Promise.all([
    consumeRateLimit("member_code_email", `${tenantId}:${email}`, 5),
    consumeRateLimit("member_code_ip", ip, 20),
  ]);
  if (!emailAllowed || !ipAllowed) return { outcome: "rate_limited" };

  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  const codeHash = await bcrypt.hash(code, 12);
  await db.insert(memberAuthCodes).values({
    tenantId,
    email,
    codeHash,
    expiresAt: new Date(Date.now() + CODE_LIFETIME_MS),
  });
  try {
    const delivery = await mailer().sendCode(email, code);
    return isDevEchoAuthCodeEnabled()
      ? { outcome: "ok", code, delivery }
      : { outcome: "ok" };
  } catch (error) {
    if (isDevEchoAuthCodeEnabled()) {
      return { outcome: "ok", code };
    }
    throw error;
  }
}

export type VerifyResult =
  | { ok: true; token: string; member: typeof members.$inferSelect }
  | { ok: false; reason: "invalid" | "expired" };

export async function verifyMemberCode(
  tenantId: string,
  email: string,
  code: string,
  deviceLabel?: string,
): Promise<VerifyResult> {
  /*
   * The row lock deliberately spans bcrypt work. This is a small and bounded
   * operation, and it means each attempt observes and advances one authoritative
   * counter. In particular, a code can be consumed by only one valid request.
   */
  return db.transaction(async (tx) => {
    const [authCode] = await tx
      .select()
      .from(memberAuthCodes)
      .where(
        and(
          eq(memberAuthCodes.tenantId, tenantId),
          eq(memberAuthCodes.email, email),
          isNull(memberAuthCodes.consumedAt),
        ),
      )
      .orderBy(desc(memberAuthCodes.createdAt))
      .limit(1)
      .for("update");

    if (!authCode || authCode.expiresAt <= new Date() || authCode.attempts >= 5) {
      return { ok: false, reason: "expired" };
    }

    const valid = await bcrypt.compare(code, authCode.codeHash);
    if (!valid) {
      const attempts = authCode.attempts + 1;
      await tx
        .update(memberAuthCodes)
        .set({
          attempts,
          ...(attempts >= 5 ? { consumedAt: new Date() } : {}),
        })
        .where(eq(memberAuthCodes.id, authCode.id));
      return { ok: false, reason: "invalid" };
    }

    const now = new Date();
    const token = randomBytes(32).toString("base64url");
    const existing = await tx.query.members.findFirst({
      where: and(eq(members.tenantId, tenantId), eq(members.email, email)),
    });
    const member =
      existing ??
      (
        await tx
          .insert(members)
          .values({ tenantId, email, name: email, memberSince: now })
          .returning()
      )[0]!;
    await tx
      .update(memberAuthCodes)
      .set({ consumedAt: now })
      .where(and(eq(memberAuthCodes.id, authCode.id), isNull(memberAuthCodes.consumedAt)));
    await tx.insert(memberSessions).values({
      tenantId,
      memberId: member.id,
      tokenHash: tokenHash(token),
      expiresAt: new Date(now.getTime() + SESSION_LIFETIME_MS),
      deviceLabel: typeof deviceLabel === "string" ? deviceLabel.slice(0, 120) : null,
    });
    return { ok: true, token, member };
  });
}

export async function findMemberSession(token: string) {
  return db.query.memberSessions.findFirst({
    where: and(
      eq(memberSessions.tokenHash, tokenHash(token)),
      gt(memberSessions.expiresAt, new Date()),
      isNull(memberSessions.revokedAt),
    ),
  });
}