import { enabledModules } from "./../server/tenant-module-config";
import { signupRouter } from "./signup";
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
  isMemberSmsConfigured,
  normalizeSmsPhone,
  requestMemberSmsCode,
  verifyMemberSmsCode,
} from "../server/member-sms-auth";
import {
  confirmStaffPasswordReset,
  requestStaffPasswordReset,
} from "../server/staff-password-reset";
import { resolveTenant } from "../server/tenant-resolution";
import type { TenantRequest } from "../server/request-context";
import {
  clearMemberBrowserSessionCookie,
  setMemberBrowserSessionCookie,
} from "../server/member-browser-session";
import { capabilities as coldBeerCapabilities } from "../cbt/core";
import { matchesMemberCheckoutReturnState } from "../server/member-checkout-return";

const router: IRouter = Router();
const GENERIC_CODE_RESPONSE = '{"status":"ok"}';
const GENERIC_RESET_RESPONSE = '{"status":"ok"}';
const MEMBER_BROWSER_LOGIN_HEADER = "X-Tenvo-Member-Browser";

function memberView(member: AuthenticatedMemberRequest["member"]) {
  const name = member.name.trim();
  const phone = member.phone ?? null;
  return {
    id: member.id,
    email: member.email ?? member.contactEmail ?? null,
    name: member.name,
    phone,
    phoneVerified: Boolean(member.phoneVerifiedAt),
    status: member.status,
    profileComplete: name.length >= 2 && name.length <= 80 && Boolean(normalizeMemberPhone(phone)),
    createdAt: member.createdAt instanceof Date ? member.createdAt.toISOString() : null,
  };
}

router.get("/auth/methods", resolveTenant, (req: TenantRequest, res) => {
  if (!req.tenant) return;
  res.json({
    email: { available: true },
    sms: { available: isMemberSmsConfigured() },
  });
});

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
    const member = memberView(result.member as AuthenticatedMemberRequest["member"]);
    if (req.get(MEMBER_BROWSER_LOGIN_HEADER) === "true") {
      await setMemberBrowserSessionCookie(res, result.token);
      res.status(200).json({ member });
      return;
    }
    res.status(200).json({ token: result.token, member });
  } catch (error) {
    req.log.error({ event: "member_code_verification_failed" }, "Member code verification failed");
    res.status(500).json({ error: "AUTH_VERIFICATION_FAILED", message: "Unable to verify the sign-in code." });
  }
});

router.post("/auth/phone/request-code", resolveTenant, async (req: TenantRequest, res) => {
  const phone = normalizeSmsPhone(req.body?.phone);
  if (!phone || !req.tenant) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "A valid phone number is required." });
    return;
  }
  if (!isMemberSmsConfigured()) {
    res.status(503).json({ error: "SMS_NOT_CONFIGURED", message: "SMS sign-in is not available." });
    return;
  }
  try {
    const outcome = await requestMemberSmsCode({
      tenantId: req.tenant.id,
      phone,
      ip: clientIp(req.ip),
      purpose: "login",
    });
    if (outcome !== "ok") {
      res.status(429).json({
        error: outcome === "cooldown" ? "RESEND_COOLDOWN" : "RATE_LIMITED",
        message: outcome === "cooldown"
          ? "Wait before requesting another code."
          : "Too many code requests. Try again later.",
      });
      return;
    }
    res.type("application/json").status(200).send(GENERIC_CODE_RESPONSE);
  } catch {
    req.log.error({ event: "member_sms_request_failed" }, "Member SMS request failed");
    res.status(503).json({ error: "SMS_DELIVERY_UNAVAILABLE", message: "Unable to send a phone sign-in code." });
  }
});

router.post("/auth/phone/verify-code", resolveTenant, async (req: TenantRequest, res) => {
  const phone = normalizeSmsPhone(req.body?.phone);
  const code = typeof req.body?.code === "string" && /^\d{4,10}$/.test(req.body.code)
    ? req.body.code
    : undefined;
  if (!phone || !code || !req.tenant) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "A valid phone and verification code are required." });
    return;
  }
  try {
    const result = await verifyMemberSmsCode({
      tenantId: req.tenant.id,
      phone,
      code,
      ip: clientIp(req.ip),
      purpose: "login",
      deviceLabel: req.body?.deviceLabel,
    });
    if (!result.ok) {
      if (result.reason === "rate_limited") {
        res.status(429).json({ error: "RATE_LIMITED", message: "Too many verification attempts. Try again later." });
      } else if (result.reason === "link_required") {
        res.status(409).json({
          error: "PHONE_LINK_REQUIRED",
          message: "Sign in with email and verify this phone from your account before using phone sign-in.",
        });
      } else {
        res.status(401).json({ error: "CODE_INVALID", message: "The verification code is invalid or expired." });
      }
      return;
    }
    if (!("token" in result)) {
      res.status(500).json({ error: "AUTH_VERIFICATION_FAILED", message: "Unable to verify the phone sign-in code." });
      return;
    }
    const member = memberView(result.member as AuthenticatedMemberRequest["member"]);
    if (req.get(MEMBER_BROWSER_LOGIN_HEADER) === "true") {
      await setMemberBrowserSessionCookie(res, result.token);
      res.json({ member });
      return;
    }
    res.json({ token: result.token, member });
  } catch {
    req.log.error({ event: "member_sms_verification_failed" }, "Member SMS verification failed");
    res.status(503).json({ error: "SMS_VERIFICATION_UNAVAILABLE", message: "Unable to verify the phone sign-in code." });
  }
});

router.post("/auth/logout", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  if (req.memberSession) {
    await db.update(memberSessions)
      .set({ revokedAt: new Date() })
      .where(eq(memberSessions.id, req.memberSession.id));
  }
  clearMemberBrowserSessionCookie(res);
  res.status(204).end();
});

router.get("/me", requireMember, (req: AuthenticatedMemberRequest, res) => {
  res.json({ member: memberView(req.member) });
});

router.post(
  "/me/checkout-return",
  requireMember,
  (req: AuthenticatedMemberRequest, res) => {
    const session = req.memberSession;
    if (
      req.memberAuthMethod !== "cookie" ||
      !session ||
      !matchesMemberCheckoutReturnState(req.body?.returnState, {
        sessionId: session.id,
        tenantId: session.tenantId,
        memberId: session.memberId,
        expiresAt: session.expiresAt,
      })
    ) {
      res.status(403).json({
        error: "CHECKOUT_RETURN_INVALID",
        message: "This checkout return is invalid or has expired. Sign in to continue.",
      });
      return;
    }
    // A browser redirect is not evidence of payment. This endpoint only
    // restores the authenticated member context; the signed Stripe webhook
    // remains the sole authority that can activate paid coverage.
    res.json({
      status: "payment_pending",
      member: memberView(req.member),
    });
  },
);

router.post("/me/phone/request-code", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const phone = normalizeSmsPhone(req.body?.phone);
  if (!phone) {
    res.status(400).json({ error: "INVALID_PHONE", message: "A valid phone number is required." });
    return;
  }
  if (!isMemberSmsConfigured()) {
    res.status(503).json({ error: "SMS_NOT_CONFIGURED", message: "SMS verification is not available." });
    return;
  }
  try {
    const outcome = await requestMemberSmsCode({
      tenantId: req.tenantId!,
      memberId: req.memberId!,
      phone,
      ip: clientIp(req.ip),
      purpose: "link",
    });
    if (outcome !== "ok") {
      res.status(429).json({
        error: outcome === "cooldown" ? "RESEND_COOLDOWN" : "RATE_LIMITED",
        message: outcome === "cooldown"
          ? "Wait before requesting another code."
          : "Too many code requests. Try again later.",
      });
      return;
    }
    res.type("application/json").status(200).send(GENERIC_CODE_RESPONSE);
  } catch {
    req.log.error({ event: "member_phone_link_request_failed", memberId: req.memberId }, "Member phone link request failed");
    res.status(503).json({ error: "SMS_DELIVERY_UNAVAILABLE", message: "Unable to send a phone verification code." });
  }
});

router.post("/me/phone/verify-code", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const phone = normalizeSmsPhone(req.body?.phone);
  const code = typeof req.body?.code === "string" && /^\d{4,10}$/.test(req.body.code)
    ? req.body.code
    : undefined;
  if (!phone || !code) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "A valid phone and verification code are required." });
    return;
  }
  try {
    const result = await verifyMemberSmsCode({
      tenantId: req.tenantId!,
      memberId: req.memberId!,
      phone,
      code,
      ip: clientIp(req.ip),
      purpose: "link",
    });
    if (!result.ok) {
      if (result.reason === "phone_in_use") {
        res.status(409).json({ error: "PHONE_IN_USE", message: "That phone number is already associated with another member." });
      } else if (result.reason === "rate_limited") {
        res.status(429).json({ error: "RATE_LIMITED", message: "Too many verification attempts. Try again later." });
      } else {
        res.status(401).json({ error: "CODE_INVALID", message: "The verification code is invalid or expired." });
      }
      return;
    }
    res.json({ member: memberView(result.member as AuthenticatedMemberRequest["member"]) });
  } catch {
    req.log.error({ event: "member_phone_link_verification_failed", memberId: req.memberId }, "Member phone link verification failed");
    res.status(503).json({ error: "SMS_VERIFICATION_UNAVAILABLE", message: "Unable to verify the phone verification code." });
  }
});

router.patch("/me/profile", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    res.status(400).json({ error: "INVALID_PROFILE", message: "A profile object is required." });
    return;
  }
  const keys = Object.keys(body);
  if (!keys.length || keys.some((key) => key !== "name" && key !== "phone" && key !== "email")) {
    res.status(400).json({ error: "INVALID_PROFILE", message: "Only name, contact email and an unverified contact phone may be updated directly." });
    return;
  }
  const update: { name?: string; phone?: string; contactEmail?: string } = {};
  if (Object.hasOwn(body, "email")) {
    const email = normalizeEmail(body.email);
    if (!email) {
      res.status(400).json({ error: "INVALID_EMAIL", message: "Enter a valid email address." });
      return;
    }
    // Stored as a contact address only; it is never used to sign in.
    update.contactEmail = email;
  }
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
    const [current] = await tx
      .select()
      .from(members)
      .where(and(eq(members.id, req.memberId!), eq(members.tenantId, req.tenantId!)))
      .limit(1)
      .for("update");
    if (!current) return { updated: undefined };
    if (
      update.phone &&
      current.phoneVerifiedAt &&
      normalizeMemberPhone(current.phone) !== update.phone
    ) {
      return { updated: undefined, phoneVerificationRequired: true as const };
    }
    if (
      update.phone &&
      current.phoneVerifiedAt &&
      normalizeMemberPhone(current.phone) === update.phone
    ) {
      delete update.phone;
    }
    const [updated] = await tx
      .update(members)
      .set({ ...update, updatedAt: new Date() })
      .where(and(eq(members.id, req.memberId!), eq(members.tenantId, req.tenantId!)))
      .returning();
    return { updated };
  });
  if (outcome.phoneVerificationRequired) {
    res.status(400).json({
      error: "PHONE_VERIFICATION_REQUIRED",
      message: "Use the authenticated phone verification flow to change a verified phone number.",
    });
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
  const tenant = req.session.staffTenantId
    ? await db.query.tenants.findFirst({ where: eq(tenants.id, req.session.staffTenantId) })
    : undefined;
  const viewingAsOwner = staff.role === "platform_admin" && !!tenant && req.session.staffViewAs === "owner";
  res.json({
    staff: { id: staff.id, name: staff.name, role: viewingAsOwner ? "owner" : staff.role },
    // Present only while a platform administrator is looking at the business as its owner.
    ...(viewingAsOwner ? { viewingAs: "owner" } : {}),
    tenantId: req.session.staffTenantId ?? null,
    tenantSlug: tenant?.slug ?? null,
    tenantName: tenant?.name ?? null,
    operatingMode: tenant?.operatingMode ?? "loyalty",
    // Per-business settings the dashboard uses to decide what to show.
    coldBeer: tenant ? [...await coldBeerCapabilities(tenant.id).catch(() => new Set<string>())] : [],
    modules: tenant ? enabledModules(tenant.features) : [],
    adminSections: Array.isArray((tenant?.features as Record<string, unknown> | undefined)?.adminSections)
      ? (tenant!.features as Record<string, unknown>).adminSections
      : null,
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

router.post("/staff/switch-tenant", requireStaff("platform_admin", false, { allowWhileViewingAsOwner: true }), async (req: TenantRequest, res) => {
  const tenantId = typeof req.body?.tenantId === "string" ? req.body.tenantId : "";
  const viewAs = req.body?.viewAs;
  if (viewAs !== undefined && viewAs !== "owner") {
    res.status(400).json({ error: "INVALID_VIEW_AS", message: "You can only view a business as its owner." });
    return;
  }
  const tenant = tenantId ? await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) }) : undefined;
  if (!tenant || tenant.status !== "active") {
    res.status(400).json({ error: "INVALID_TENANT", message: "An active tenant is required." });
    return;
  }
  req.session.staffTenantId = tenant.id;
  if (viewAs === "owner") req.session.staffViewAs = "owner";
  else delete req.session.staffViewAs;
  await db.insert(adminAuditLogs).values({
    tenantId: tenant.id,
    staffUserId: req.session.staffUserId!,
    action: viewAs === "owner" ? "tenant.viewed_as_owner" : "tenant.switched",
    entityType: "tenant",
    entityId: tenant.id,
    details: { tenantId: tenant.id, source: "platform_admin_switch" },
  });
  res.status(204).end();
});

// Ends "View as owner". The administrator stays on the same business with their own access.
router.post("/staff/view-as/exit", requireStaff("platform_admin", true, { allowWhileViewingAsOwner: true }), async (req: TenantRequest, res) => {
  if (req.session.staffViewAs && req.session.staffTenantId) {
    await db.insert(adminAuditLogs).values({
      tenantId: req.session.staffTenantId,
      staffUserId: req.session.staffUserId!,
      action: "tenant.view_as_owner_ended",
      entityType: "tenant",
      entityId: req.session.staffTenantId,
      details: {},
    });
  }
  delete req.session.staffViewAs;
  res.status(204).end();
});

router.use(signupRouter);
export default router;