import { Router, type IRouter } from "express";
import { and, asc, eq, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { db } from "@workspace/db";
import { adminAuditLogs, memberSessions, members, staffUsers, tenants } from "@workspace/db/schema";
import { requireMember, requireStaff, type AuthenticatedMemberRequest } from "../middlewares/auth";
import {
  clientIp,
  normalizeEmail,
  normalizeMemberPhone,
  requestMemberCode,
  tokenHash,
  verifyMemberCode,
} from "../server/member-auth";
import {
  confirmStaffPasswordReset,
  requestStaffPasswordReset,
} from "../server/staff-password-reset";
import { resolveTenant } from "../server/tenant-resolution";
import type { TenantRequest } from "../server/request-context";

const router: IRouter = Router();
const GENERIC_CODE_RESPONSE = '{"status":"ok"}';
const GENERIC_RESET_RESPONSE = '{"status":"ok"}';

function memberView(member: AuthenticatedMemberRequest["member"]) {
  const name = member.name.trim();
  const phone = member.phone ?? null;
  return {
    id: member.id,
    email: member.email,
    name: member.name,
    phone,
    status: member.status,
    profileComplete: name.length >= 2 && name.length <= 80 && Boolean(normalizeMemberPhone(phone)),
  };
}

router.post("/auth/request-code", resolveTenant, async (req: TenantRequest, res) => {
  const email = normalizeEmail(req.body?.email);
  if (!email || !req.tenant) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "A valid email is required." });
    return;
  }
  try {
    const outcome = await requestMemberCode(req.tenant.id, email, clientIp(req.ip));
    if (outcome.outcome === "rate_limited") {
      res.status(429).json({ error: "RATE_LIMITED", message: "Too many code requests. Try again later." });
      return;
    }
    if (outcome.code) {
      res.status(200).json({
        status: "ok",
        code: outcome.code,
        ...(outcome.delivery === undefined ? {} : { delivery: outcome.delivery }),
      });
      return;
    }
    // A fixed serialized body prevents account enumeration by response differences.
    res.type("application/json").status(200).send(GENERIC_CODE_RESPONSE);
  } catch (error) {
    req.log.error({ event: "member_code_request_failed" }, "Member code request failed");
    res.status(503).json({ error: "CODE_DELIVERY_UNAVAILABLE", message: "Unable to send a sign-in code." });
  }
});

router.post("/auth/verify-code", resolveTenant, async (req: TenantRequest, res) => {
  const email = normalizeEmail(req.body?.email);
  const code = typeof req.body?.code === "string" && /^\d{6}$/.test(req.body.code) ? req.body.code : undefined;
  if (!email || !code || !req.tenant) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "A valid email and six-digit code are required." });
    return;
  }
  try {
    const result = await verifyMemberCode(req.tenant.id, email, code, req.body?.deviceLabel);
    if (!result.ok) {
      res.status(401).json({ error: "CODE_INVALID", message: "The sign-in code is invalid or expired." });
      return;
    }
    res.status(200).json({ token: result.token, member: memberView(result.member as AuthenticatedMemberRequest["member"]) });
  } catch (error) {
    req.log.error({ event: "member_code_verification_failed" }, "Member code verification failed");
    res.status(500).json({ error: "AUTH_VERIFICATION_FAILED", message: "Unable to verify the sign-in code." });
  }
});

router.post("/auth/logout", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const token = (req.get("Authorization") ?? "").slice(7);
  await db.update(memberSessions).set({ revokedAt: new Date() }).where(eq(memberSessions.tokenHash, tokenHash(token)));
  res.status(204).end();
});

router.get("/me", requireMember, (req: AuthenticatedMemberRequest, res) => {
  res.json({ member: memberView(req.member) });
});

router.patch("/me/profile", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    res.status(400).json({ error: "INVALID_PROFILE", message: "A profile object is required." });
    return;
  }
  const keys = Object.keys(body);
  if (!keys.length || keys.some((key) => key !== "name" && key !== "phone")) {
    res.status(400).json({ error: "INVALID_PROFILE", message: "Only name and phone may be updated." });
    return;
  }
  const update: { name?: string; phone?: string } = {};
  if (Object.hasOwn(body, "name")) {
    if (typeof body.name !== "string") {
      res.status(400).json({ error: "INVALID_NAME", message: "Name must be 2 to 80 characters." });
      return;
    }
    const name = body.name.trim();
    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: "INVALID_NAME", message: "Name must be 2 to 80 characters." });
      return;
    }
    update.name = name;
  }
  if (Object.hasOwn(body, "phone")) {
    const phone = normalizeMemberPhone(body.phone);
    if (!phone) {
      res.status(400).json({ error: "INVALID_PHONE", message: "Phone must be a valid 10 or 11 digit number." });
      return;
    }
    update.phone = phone;
  }
  const outcome = await db.transaction(async (tx) => {
    if (update.phone) {
      // Serialize claims for the same tenant + canonical phone without relying on legacy formatting.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${req.tenantId}:${update.phone}`}, 0))`,
      );
      const conflict = await tx.execute(sql`
        SELECT id FROM members
        WHERE tenant_id = ${req.tenantId}
          AND id <> ${req.memberId}
          AND phone IS NOT NULL
          AND regexp_replace(phone, '[^0-9]', '', 'g') =
              regexp_replace(${update.phone}, '[^0-9]', '', 'g')
        LIMIT 1
      `);
      if (conflict.rows.length) return { conflict: true as const };
    }
    const [updated] = await tx
      .update(members)
      .set({ ...update, updatedAt: new Date() })
      .where(and(eq(members.id, req.memberId!), eq(members.tenantId, req.tenantId!)))
      .returning();
    return { conflict: false as const, updated };
  });
  if (outcome.conflict) {
    res.status(409).json({ error: "PHONE_IN_USE", message: "That phone number is already associated with another member." });
    return;
  }
  const updated = outcome.updated;
  if (!updated) {
    res.status(404).json({ error: "MEMBER_NOT_FOUND", message: "Member profile was not found." });
    return;
  }
  res.json({ member: memberView(updated) });
});

router.get("/members/:memberId", requireMember, (req: AuthenticatedMemberRequest, res) => {
  if (req.params.memberId !== req.memberId) {
    res.status(403).json({ error: "MEMBER_FORBIDDEN", message: "Members may only access their own record." });
    return;
  }
  res.json({ member: memberView(req.member) });
});

router.post("/staff/login", async (req: TenantRequest, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!email || !password) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "Email and password are required." });
    return;
  }
  const staff = await db.query.staffUsers.findFirst({ where: eq(staffUsers.email, email) });
  if (!staff || !staff.active || !staff.passwordHash || !(await bcrypt.compare(password, staff.passwordHash))) {
    res.status(401).json({ error: "STAFF_LOGIN_INVALID", message: "Invalid staff credentials." });
    return;
  }
  if (!staff.tenantId && staff.role !== "platform_admin") {
    res.status(403).json({ error: "STAFF_FORBIDDEN", message: "Staff tenant context is required." });
    return;
  }
  await new Promise<void>((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
  req.session.staffUserId = staff.id;
  req.session.staffRole = staff.role;
  req.session.staffTenantId = staff.tenantId ?? undefined;
  req.session.staffPasswordVersion = staff.passwordVersion;
  await db.update(staffUsers).set({ lastLoginAt: new Date() }).where(eq(staffUsers.id, staff.id));
  res.status(200).json({ staff: { id: staff.id, name: staff.name, role: staff.role } });
});

router.post("/staff/password-reset/request", async (req: TenantRequest, res) => {
  const email = normalizeEmail(req.body?.email);
  if (!email) {
    res.status(400).json({
      error: "INVALID_REQUEST",
      message: "A valid email is required.",
    });
    return;
  }

  try {
    const result = await requestStaffPasswordReset(
      email,
      clientIp(req.ip),
      () => {
        req.log.error(
          { event: "staff_password_reset_delivery_failed" },
          "Staff password reset delivery failed",
        );
      },
    );
    if (result.outcome === "rate_limited") {
      res.status(429).json({
        error: "RATE_LIMITED",
        message: "Too many reset requests. Try again later.",
      });
      return;
    }
    if (result.outcome === "delivery_unavailable") {
      res.status(503).json({
        error: "EMAIL_DELIVERY_UNAVAILABLE",
        message: "Password reset email delivery is unavailable.",
      });
      return;
    }
    // Keep the exact response identical for registered and unknown addresses.
    res.type("application/json").status(200).send(GENERIC_RESET_RESPONSE);
  } catch {
    req.log.error(
      { event: "staff_password_reset_delivery_failed" },
      "Staff password reset delivery failed",
    );
    res.status(503).json({
      error: "EMAIL_DELIVERY_UNAVAILABLE",
      message: "Password reset email delivery is unavailable.",
    });
  }
});

router.post("/staff/password-reset/confirm", async (req: TenantRequest, res) => {
  const token =
    typeof req.body?.token === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(req.body.token)
      ? req.body.token
      : "";
  const password =
    typeof req.body?.password === "string" ? req.body.password : "";
  if (!token || password.length < 12 || password.length > 128) {
    res.status(400).json({
      error: "INVALID_REQUEST",
      message: "Use a valid reset link and a password of 12 to 128 characters.",
    });
    return;
  }

  try {
    const result = await confirmStaffPasswordReset(
      token,
      password,
      clientIp(req.ip),
    );
    if (result.outcome === "rate_limited") {
      res.status(429).json({
        error: "RATE_LIMITED",
        message: "Too many reset attempts. Try again later.",
      });
      return;
    }
    if (result.outcome === "expired") {
      res.status(410).json({
        error: "RESET_LINK_EXPIRED",
        message: "This reset link has expired. Request a new one.",
      });
      return;
    }
    if (result.outcome === "used") {
      res.status(410).json({
        error: "RESET_LINK_USED",
        message: "This reset link has already been used. Request a new one.",
      });
      return;
    }
    if (result.outcome === "invalid") {
      res.status(400).json({
        error: "RESET_LINK_INVALID",
        message: "This reset link is invalid. Request a new one.",
      });
      return;
    }

    await new Promise<void>((resolve) => {
      req.session.destroy(() => resolve());
    });
    res.clearCookie("staff.sid");
    res.status(200).json({ status: "ok" });
  } catch {
    req.log.error(
      { event: "staff_password_reset_confirmation_failed" },
      "Staff password reset confirmation failed",
    );
    res.status(503).json({
      error: "PASSWORD_RESET_UNAVAILABLE",
      message: "Password reset is temporarily unavailable.",
    });
  }
});

router.post("/staff/pin-login", requireStaff(), async (req: TenantRequest, res) => {
  const pin = typeof req.body?.pin === "string" && /^\d+$/.test(req.body.pin) ? req.body.pin : "";
  const staff = req.session.staffUserId
    ? await db.query.staffUsers.findFirst({ where: eq(staffUsers.id, req.session.staffUserId) })
    : undefined;
  if (!pin || !staff?.pinHash || !(await bcrypt.compare(pin, staff.pinHash))) {
    res.status(401).json({ error: "STAFF_PIN_INVALID", message: "Invalid staff PIN." });
    return;
  }
  res.status(200).json({ staff: { id: staff.id, name: staff.name, role: staff.role } });
});

router.post("/staff/logout", (req: TenantRequest, res, next) => {
  req.session.destroy((error) => {
    if (error) {
      next(error);
      return;
    }
    res.clearCookie("staff.sid");
    res.status(204).end();
  });
});

router.get("/staff/me", requireStaff("staff", true), async (req: TenantRequest, res) => {
  const staff = req.session.staffUserId
    ? await db.query.staffUsers.findFirst({ where: eq(staffUsers.id, req.session.staffUserId) })
    : undefined;
  if (!staff) {
    res.status(401).json({ error: "STAFF_AUTH_REQUIRED", message: "Staff authentication is required." });
    return;
  }
  res.json({
    staff: { id: staff.id, name: staff.name, role: staff.role },
    tenantId: req.session.staffTenantId ?? null,
  });
});

router.get("/staff/tenants", requireStaff("platform_admin"), async (_req: TenantRequest, res) => {
  const availableTenants = await db.select({
    id: tenants.id,
    name: tenants.name,
    slug: tenants.slug,
    status: tenants.status,
  }).from(tenants).where(eq(tenants.status, "active")).orderBy(asc(tenants.name));
  res.json({ tenants: availableTenants });
});

router.post("/staff/switch-tenant", requireStaff("platform_admin"), async (req: TenantRequest, res) => {
  const tenantId = typeof req.body?.tenantId === "string" ? req.body.tenantId : "";
  const tenant = tenantId ? await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) }) : undefined;
  if (!tenant || tenant.status !== "active") {
    res.status(400).json({ error: "INVALID_TENANT", message: "An active tenant is required." });
    return;
  }
  req.session.staffTenantId = tenant.id;
  await db.insert(adminAuditLogs).values({
    tenantId: tenant.id,
    staffUserId: req.session.staffUserId!,
    action: "tenant.switched",
    entityType: "tenant",
    entityId: tenant.id,
    details: { tenantId: tenant.id, source: "platform_admin_switch" },
  });
  res.status(204).end();
});

export default router;