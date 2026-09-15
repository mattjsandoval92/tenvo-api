import { Router, type IRouter } from "express";
import { asc, eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { db } from "@workspace/db";
import { adminAuditLogs, memberSessions, staffUsers, tenants } from "@workspace/db/schema";
import { requireMember, requireStaff, type AuthenticatedMemberRequest } from "../middlewares/auth";
import {
  clientIp,
  normalizeEmail,
  requestMemberCode,
  tokenHash,
  verifyMemberCode,
} from "../server/member-auth";
import { resolveTenant } from "../server/tenant-resolution";
import type { TenantRequest } from "../server/request-context";

const router: IRouter = Router();
const GENERIC_CODE_RESPONSE = '{"status":"ok"}';

function memberView(member: AuthenticatedMemberRequest["member"]) {
  return { id: member.id, email: member.email, name: member.name, status: member.status };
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
  await db.update(staffUsers).set({ lastLoginAt: new Date() }).where(eq(staffUsers.id, staff.id));
  res.status(200).json({ staff: { id: staff.id, name: staff.name, role: staff.role } });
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