import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, eq, isNull, lte, ne, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  authRateLimits,
  staffPasswordResetTokens,
  staffUsers,
} from "@workspace/db/schema";
import { absoluteUrl } from "../config/base-urls";

const RESET_LIFETIME_MS = 20 * 60 * 1000;
const EMAIL_REQUEST_LIMIT = 5;
const IP_REQUEST_LIMIT = 20;
const CONFIRM_IP_LIMIT = 10;
const MINIMUM_REQUEST_DURATION_MS = 400;

export type StaffPasswordResetMailer = {
  sendReset(email: string, resetUrl: string): Promise<unknown>;
  /** Invitations reuse the reset link with invite copy. Test mailers may leave it out. */
  sendInvite?(email: string, inviteUrl: string, details: { businessName: string; inviterName: string; name: string }): Promise<unknown>;
};

let testMailer: StaffPasswordResetMailer | undefined;

export function setStaffPasswordResetMailerForTests(
  mailer?: StaffPasswordResetMailer,
): void {
  testMailer = mailer;
}

export function isStaffPasswordResetDeliveryConfigured(): boolean {
  if (testMailer) return true;
  const publicUrlReady =
    process.env.NODE_ENV !== "production" || Boolean(process.env.ADMIN_BASE_URL);
  return Boolean(
    process.env.RESEND_API_KEY &&
      process.env.MAIL_FROM &&
      publicUrlReady,
  );
}

function hashValue(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function waitForMinimumDuration(startedAt: number): Promise<void> {
  const remaining = MINIMUM_REQUEST_DURATION_MS - (Date.now() - startedAt);
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

export function staffPasswordResetTokenHash(token: string): string {
  return hashValue(token);
}

function resendMailer(): StaffPasswordResetMailer {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!apiKey || !from) {
    throw new Error("Password reset email delivery is not configured");
  }

  return {
    async sendReset(email, resetUrl) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject: "Reset your Tenvo password",
          text: [
            "A password reset was requested for your Tenvo workspace account.",
            "",
            `Reset your password: ${resetUrl}`,
            "",
            "This link expires in 20 minutes and can be used once.",
            "If you did not request this, you can ignore this email.",
          ].join("\n"),
        }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        id?: string;
        message?: string;
        name?: string;
      };
      if (!response.ok || !result.id) {
        throw new Error(
          `Resend rejected the password reset email (${response.status}): ${
            result.message ?? result.name ?? "unknown error"
          }`,
        );
      }
      return { id: result.id };
    },
    async sendInvite(email, inviteUrl, { businessName, inviterName, name }) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from,
          to: [email],
          subject: `You're invited to manage ${businessName} on Tenvo`,
          text: [
            `Hi ${name.split(/\s+/)[0] || "there"},`,
            "",
            `${inviterName} invited you to manage ${businessName} on Tenvo. It's where you update your app: bars and readings, events, updates, socials and members.`,
            "",
            `Set your password: ${inviteUrl}`,
            "",
            `Then sign in at ${absoluteUrl("admin", "/admin/")} with ${email}.`,
            "This link expires in 7 days and can be used once.",
          ].join("\n"),
        }),
      });
      const result = (await response.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
      if (!response.ok || !result.id) throw new Error(`Resend rejected the invite email (${response.status}): ${result.message ?? result.name ?? "unknown error"}`);
      return { id: result.id };
    },
  };
}

function mailer(): StaffPasswordResetMailer {
  return testMailer ?? resendMailer();
}

async function consumeRateLimit(
  scope: string,
  rawKey: string,
  maximum: number,
): Promise<boolean> {
  const now = new Date();
  const windowStartedAt = new Date(now);
  windowStartedAt.setMinutes(0, 0, 0);
  const [result] = await db
    .insert(authRateLimits)
    .values({
      scope,
      key: hashValue(rawKey),
      windowStartedAt,
      count: 1,
    })
    .onConflictDoUpdate({
      target: [
        authRateLimits.scope,
        authRateLimits.key,
        authRateLimits.windowStartedAt,
      ],
      set: { count: sql`${authRateLimits.count} + 1` },
    })
    .returning({ count: authRateLimits.count });
  return (result?.count ?? maximum + 1) <= maximum;
}

export type ResetRequestResult =
  | { outcome: "ok" }
  | { outcome: "rate_limited" }
  | { outcome: "delivery_unavailable" };

export async function requestStaffPasswordReset(
  email: string,
  ip: string,
  onDeliveryError?: () => void,
): Promise<ResetRequestResult> {
  const startedAt = Date.now();
  const [emailAllowed, ipAllowed] = await Promise.all([
    consumeRateLimit("staff_password_reset_email", email, EMAIL_REQUEST_LIMIT),
    consumeRateLimit("staff_password_reset_ip", ip, IP_REQUEST_LIMIT),
  ]);
  if (!emailAllowed || !ipAllowed) return { outcome: "rate_limited" };
  if (!isStaffPasswordResetDeliveryConfigured()) {
    return { outcome: "delivery_unavailable" };
  }

  // Generate equivalent cryptographic work before account lookup to reduce
  // timing differences between registered and unknown addresses.
  const token = randomBytes(32).toString("base64url");
  const tokenHash = staffPasswordResetTokenHash(token);
  const staff = await db.query.staffUsers.findFirst({
    where: and(eq(staffUsers.email, email), eq(staffUsers.active, true)),
  });
  if (!staff) {
    await waitForMinimumDuration(startedAt);
    return { outcome: "ok" };
  }

  let resetRow: { id: string; createdAt: Date } | undefined;
  try {
    [resetRow] = await db
      .insert(staffPasswordResetTokens)
      .values({
        staffUserId: staff.id,
        tokenHash,
        expiresAt: new Date(Date.now() + RESET_LIFETIME_MS),
      })
      .returning({
        id: staffPasswordResetTokens.id,
        createdAt: staffPasswordResetTokens.createdAt,
      });
  } catch {
    onDeliveryError?.();
    await waitForMinimumDuration(startedAt);
    return { outcome: "ok" };
  }
  if (!resetRow) {
    onDeliveryError?.();
    await waitForMinimumDuration(startedAt);
    return { outcome: "ok" };
  }
  const createdResetRow = resetRow;

  void (async () => {
    const resetUrl = absoluteUrl(
      "admin",
      `/admin/#/reset-password?token=${encodeURIComponent(token)}`,
    );
    await mailer().sendReset(staff.email, resetUrl);
    await db
      .update(staffPasswordResetTokens)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(staffPasswordResetTokens.staffUserId, staff.id),
          ne(staffPasswordResetTokens.id, createdResetRow.id),
          lte(
            staffPasswordResetTokens.createdAt,
            createdResetRow.createdAt,
          ),
          isNull(staffPasswordResetTokens.consumedAt),
        ),
      );
  })().catch(async () => {
    try {
      await db
        .delete(staffPasswordResetTokens)
        .where(eq(staffPasswordResetTokens.id, createdResetRow.id));
    } catch {
      // The generic delivery error below is still emitted if cleanup also fails.
    }
    onDeliveryError?.();
  });

  await waitForMinimumDuration(startedAt);
  return { outcome: "ok" };
}

export type ResetConfirmationResult =
  | { outcome: "ok" }
  | { outcome: "invalid" }
  | { outcome: "expired" }
  | { outcome: "used" }
  | { outcome: "rate_limited" };

export async function confirmStaffPasswordReset(
  token: string,
  password: string,
  ip: string,
): Promise<ResetConfirmationResult> {
  const allowed = await consumeRateLimit(
    "staff_password_reset_confirm_ip",
    ip,
    CONFIRM_IP_LIMIT,
  );
  if (!allowed) return { outcome: "rate_limited" };

  const tokenHash = staffPasswordResetTokenHash(token);

  return db.transaction(async (tx) => {
    const [reset] = await tx
      .select()
      .from(staffPasswordResetTokens)
      .where(eq(staffPasswordResetTokens.tokenHash, tokenHash))
      .for("update");
    if (!reset) return { outcome: "invalid" };
    if (reset.consumedAt) return { outcome: "used" };
    if (reset.expiresAt.getTime() <= Date.now()) return { outcome: "expired" };

    const [staff] = await tx
      .select({ id: staffUsers.id })
      .from(staffUsers)
      .where(
        and(
          eq(staffUsers.id, reset.staffUserId),
          eq(staffUsers.active, true),
        ),
      );
    if (!staff) return { outcome: "invalid" };

    const passwordHash = await bcrypt.hash(password, 12);
    await tx
      .update(staffUsers)
      .set({
        passwordHash,
        passwordVersion: sql`${staffUsers.passwordVersion} + 1`,
      })
      .where(eq(staffUsers.id, staff.id));
    await tx
      .update(staffPasswordResetTokens)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(staffPasswordResetTokens.staffUserId, staff.id),
          isNull(staffPasswordResetTokens.consumedAt),
        ),
      );

    return { outcome: "ok" };
  });
}
const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
export type StaffInviteResult =
  | { outcome: "sent"; staffId: string; created: boolean }
  | { outcome: "email_in_use" }
  | { outcome: "inactive" }
  | { outcome: "delivery_unavailable" }
  | { outcome: "delivery_failed" };

/**
 * Invite someone to run a business on Tenvo. Creates the owner account with an unusable random
 * password (nobody ever knows it), then emails a one-time, 7-day link to choose their own password.
 * Inviting the same person again sends a fresh link and voids the old one. An email that already
 * belongs to another business is refused: staff emails are unique across Tenvo.
 */
export async function inviteStaffOwner(
  input: { tenantId: string; businessName: string; inviterName: string; name: string; email: string },
): Promise<StaffInviteResult> {
  if (!isStaffPasswordResetDeliveryConfigured()) return { outcome: "delivery_unavailable" };
  const existing = await db.query.staffUsers.findFirst({ where: eq(staffUsers.email, input.email) });
  if (existing && existing.tenantId !== input.tenantId) return { outcome: "email_in_use" };
  if (existing && !existing.active) return { outcome: "inactive" };

  let staffId = existing?.id;
  if (!staffId) {
    const [created] = await db.insert(staffUsers).values({
      tenantId: input.tenantId,
      email: input.email,
      name: input.name,
      role: "owner",
      permissions: {},
      passwordHash: await bcrypt.hash(randomBytes(32).toString("base64url"), 12),
    }).returning({ id: staffUsers.id });
    staffId = created!.id;
  }

  const token = randomBytes(32).toString("base64url");
  const [row] = await db.insert(staffPasswordResetTokens).values({
    staffUserId: staffId,
    tokenHash: staffPasswordResetTokenHash(token),
    expiresAt: new Date(Date.now() + INVITE_LIFETIME_MS),
  }).returning({ id: staffPasswordResetTokens.id, createdAt: staffPasswordResetTokens.createdAt });
  const inviteUrl = absoluteUrl("admin", `/admin/#/reset-password?token=${encodeURIComponent(token)}&invite=1`);
  try {
    const m = mailer();
    if (m.sendInvite) await m.sendInvite(input.email, inviteUrl, input);
    else await m.sendReset(input.email, inviteUrl);
  } catch {
    await db.delete(staffPasswordResetTokens).where(eq(staffPasswordResetTokens.id, row!.id)).catch(() => undefined);
    return { outcome: "delivery_failed" };
  }
  // Only the newest link works.
  await db.update(staffPasswordResetTokens).set({ consumedAt: new Date() }).where(and(
    eq(staffPasswordResetTokens.staffUserId, staffId),
    ne(staffPasswordResetTokens.id, row!.id),
    isNull(staffPasswordResetTokens.consumedAt),
  ));
  return { outcome: "sent", staffId, created: !existing };
}
