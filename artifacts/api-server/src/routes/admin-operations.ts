import { marketingFor } from "./member-preferences";
import { Router, type IRouter, type Response } from "express";
import bcrypt from "bcryptjs";
import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  adminAuditLogs,
  entitlements,
  locationSchedule,
  locations,
  members,
  memberships,
  plans,
  redemptions,
  staffUsers,
  tenants,
  type EntitlementBalances,
  type PlanBenefit,
} from "@workspace/db/schema";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { getTenantMode, requireLoyaltyMode } from "../server/services/tenant-mode";
import { enabledModules } from "../server/tenant-module-config";

const router: IRouter = Router();

const uuid = z.string().uuid();
const optionalText = z.string().trim().max(500).nullable().optional();
const countableBenefitSchema = z.object({
  key: z.string().trim().min(1).max(80).regex(/^[a-z0-9_-]+$/),
  label: z.string().trim().min(1).max(120),
  type: z.literal("countable").default("countable"),
  quantity: z.number().int().positive(),
  period: z.enum(["day", "week", "month", "membership_period"]),
  windowCap: z.number().int().positive().optional(),
  windowPeriod: z.enum(["day", "week", "month"]).optional(),
});
const standingBenefitSchema = z.object({
  key: z.string().trim().min(1).max(80).regex(/^[a-z0-9_-]+$/),
  label: z.string().trim().min(1).max(120),
  type: z.string().trim().min(1).max(80),
  value: z.union([z.string().max(500), z.number(), z.boolean()]),
});
const benefitSchema = z.union([countableBenefitSchema, standingBenefitSchema]);
const planSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: optionalText,
  priceCents: z.number().int().nonnegative(),
  billingCadence: z.enum(["monthly", "annual"]),
  benefits: z.array(benefitSchema).max(50).refine(
    (items) => new Set(items.map((item) => item.key)).size === items.length,
    "Benefit keys must be unique.",
  ),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  confirmBenefitKeyChange: z.boolean().optional(),
});
const locationSchema = z.object({
  name: z.string().trim().min(1).max(160),
  kind: z.enum(["fixed", "mobile"]),
  address: optionalText,
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  timezone: z.string().trim().min(1).max(80),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});
const scheduleSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  venueName: z.string().trim().min(1).max(160),
  address: optionalText,
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/),
  active: z.boolean().default(true),
}).refine((value) => value.startTime < value.endTime, {
  message: "End time must be after start time.",
});
const staffSchema = z.object({
  email: z.string().email().transform((value) => value.trim().toLowerCase()),
  name: z.string().trim().min(1).max(160),
  role: z.enum(["owner", "manager", "staff"]),
  permissions: z.record(z.boolean()).default({}),
  temporaryPassword: z.string().min(12).max(200),
});
const homeLayout = z.enum(["hero_pass", "catalog_first", "sunlit-welcome", "neon-catalog"]);

type DbRow = Record<string, unknown>;

function idParam(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

function invalid(res: Response, details: unknown): void {
  res.status(400).json({ error: "INVALID_REQUEST", message: "The request is invalid.", details });
}

function dateRange(req: TenantRequest, res: Response): { start: Date; end: Date } | undefined {
  const start = typeof req.query.start === "string" ? new Date(req.query.start) : undefined;
  const end = typeof req.query.end === "string" ? new Date(req.query.end) : undefined;
  if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    res.status(400).json({ error: "INVALID_DATE_RANGE", message: "Valid start and end dates are required." });
    return undefined;
  }
  return { start, end };
}

function csvValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = value instanceof Date ? value.toISOString() : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function sendRows(req: TenantRequest, res: Response, rows: DbRow[]): void {
  if (req.query.format !== "csv") {
    res.json({ rows, rowCount: rows.length });
    return;
  }
  const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
  const body = [
    headers.join(","),
    ...rows.map((row) => headers.map((header) => csvValue(row[header])).join(",")),
  ].join("\n");
  res.type("text/csv").set("Content-Disposition", "attachment; filename=tenvo-report.csv").send(body);
}

async function audit(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  req: TenantRequest,
  action: string,
  entityType: string,
  entityId: string,
  reason?: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await tx.insert(adminAuditLogs).values({
    tenantId: req.tenantId!,
    staffUserId: req.session.staffUserId,
    action,
    entityType,
    entityId,
    reason,
    details,
  });
}

router.get("/admin/members", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const where = query
    ? and(
        eq(members.tenantId, req.tenantId!),
        or(ilike(members.name, `%${query}%`), ilike(members.email, `%${query}%`), ilike(members.contactEmail, `%${query}%`), ilike(members.phone, `%${query}%`)),
      )
    : eq(members.tenantId, req.tenantId!);
  const rows = await db.select().from(members).where(where).orderBy(asc(members.name)).limit(100);
  // App sign-ups give a contact email; show it where a sign-in email is absent.
  const marketing = await marketingFor(req.tenantId!, rows.map((m) => m.id));
  res.json({ members: rows.map((m) => ({ ...m, email: m.email ?? m.contactEmail, marketing: marketing.get(m.id) ?? { zip: null, emailOptIn: false, smsOptIn: false } })) });
});

router.get("/admin/members/:id", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const memberId = idParam(req.params.id);
  const result = await db.execute(sql`
    SELECT
      m.id, m.name, COALESCE(m.email, m.contact_email) AS email, m.phone, m.status, m.member_since, m.created_at,
      COALESCE((
        SELECT sum(CASE WHEN ms.payment_source = 'comp' THEN 0 ELSE p.price_cents END)
        FROM memberships ms
        JOIN plans p ON p.id = ms.plan_id AND p.tenant_id = ms.tenant_id
        WHERE ms.member_id = m.id AND ms.tenant_id = m.tenant_id
      ), 0)::int AS lifetime_value_cents,
      (SELECT count(*)::int FROM redemptions r
        WHERE r.member_id = m.id AND r.tenant_id = m.tenant_id) AS visit_count,
      (SELECT max(r.redeemed_at) FROM redemptions r
        WHERE r.member_id = m.id AND r.tenant_id = m.tenant_id) AS last_seen,
      CASE WHEN (SELECT count(DISTINCT r.redeemed_at::date) FROM redemptions r
          WHERE r.member_id = m.id AND r.tenant_id = m.tenant_id) > 1
        THEN round(extract(epoch FROM (
          (SELECT max(r.redeemed_at) FROM redemptions r WHERE r.member_id = m.id AND r.tenant_id = m.tenant_id) -
          (SELECT min(r.redeemed_at) FROM redemptions r WHERE r.member_id = m.id AND r.tenant_id = m.tenant_id)
        )) / 86400 / ((SELECT count(DISTINCT r.redeemed_at::date) FROM redemptions r
          WHERE r.member_id = m.id AND r.tenant_id = m.tenant_id) - 1), 1)
        ELSE NULL END AS average_days_between_visits,
      (
        SELECT l.name
        FROM redemptions r
        JOIN locations l ON l.id = r.location_id AND l.tenant_id = r.tenant_id
        WHERE r.member_id = m.id AND r.tenant_id = m.tenant_id
        GROUP BY l.id, l.name
        ORDER BY count(*) DESC, l.name
        LIMIT 1
      ) AS preferred_location
    FROM members m
    WHERE m.id = ${memberId} AND m.tenant_id = ${req.tenantId!}
  `);
  if (result.rows.length === 0) {
    res.status(404).json({ error: "MEMBER_NOT_FOUND", message: "Member not found." });
    return;
  }
  const timeline = await db.execute(sql`
    SELECT r.id, r.redeemed_at, r.benefit_key, r.quantity, r.source, r.note,
      l.id AS location_id, l.name AS location_name
    FROM redemptions r
    JOIN locations l ON l.id = r.location_id AND l.tenant_id = r.tenant_id
    WHERE r.member_id = ${memberId} AND r.tenant_id = ${req.tenantId!}
    ORDER BY r.redeemed_at DESC
  `);
  res.json({ member: result.rows[0], redemptions: timeline.rows });
});

router.post("/admin/members/:id/balance-adjustments", requireStaff("manager"), requireLoyaltyMode, async (req: TenantRequest, res): Promise<void> => {
  const parsed = z.object({
    benefitKey: z.string().trim().min(1).max(80),
    delta: z.number().int().refine((value) => value !== 0),
    reason: z.string().trim().min(3).max(500),
  }).safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const memberId = idParam(req.params.id);
  const row = await db.execute(sql`
    SELECT e.id, e.balances
    FROM entitlements e
    JOIN memberships ms ON ms.id = e.membership_id AND ms.tenant_id = e.tenant_id
    WHERE ms.member_id = ${memberId} AND ms.tenant_id = ${req.tenantId!}
      AND ms.status = 'active'
    ORDER BY e.period_end DESC LIMIT 1
  `);
  if (row.rows.length === 0) {
    res.status(404).json({ error: "ACTIVE_ENTITLEMENT_NOT_FOUND", message: "Active member entitlement not found." });
    return;
  }
  const entitlementId = String(row.rows[0].id);
  const balances = row.rows[0].balances as EntitlementBalances;
  const current = balances[parsed.data.benefitKey]?.remaining;
  if (typeof current !== "number" || current + parsed.data.delta < 0) {
    res.status(400).json({ error: "INVALID_BALANCE_ADJUSTMENT", message: "The adjustment would create an invalid balance." });
    return;
  }
  balances[parsed.data.benefitKey] = {
    ...balances[parsed.data.benefitKey],
    remaining: current + parsed.data.delta,
  };
  const updated = await db.transaction(async (tx) => {
    const [record] = await tx.update(entitlements).set({
      balances,
      version: sql`${entitlements.version} + 1`,
    }).where(and(eq(entitlements.id, entitlementId), eq(entitlements.tenantId, req.tenantId!))).returning();
    await audit(tx, req, "balance.adjusted", "member", memberId, parsed.data.reason, {
      entitlementId,
      benefitKey: parsed.data.benefitKey,
      delta: parsed.data.delta,
      previousBalance: current,
      newBalance: current + parsed.data.delta,
    });
    return record;
  });
  res.json({ entitlement: updated });
});

router.post("/admin/members/:id/deactivate", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const memberId = idParam(req.params.id);
  const [member] = await db.update(members).set({ status: "inactive", updatedAt: new Date() }).where(
    and(eq(members.id, memberId), eq(members.tenantId, req.tenantId!)),
  ).returning();
  if (!member) {
    res.status(404).json({ error: "MEMBER_NOT_FOUND", message: "Member not found." });
    return;
  }
  await db.insert(adminAuditLogs).values({
    tenantId: req.tenantId!,
    staffUserId: req.session.staffUserId,
    action: "member.deactivated",
    entityType: "member",
    entityId: member.id,
  });
  res.json({ member });
});

router.delete("/admin/members/:id", requireStaff("owner"), async (req: TenantRequest, res): Promise<void> => {
  const parsedId = uuid.safeParse(idParam(req.params.id));
  if (!parsedId.success) {
    invalid(res, parsedId.error.flatten());
    return;
  }
  const memberId = parsedId.data;
  const deletedMemberId = await db.transaction(async (tx) => {
    const [member] = await tx
      .select({ id: members.id })
      .from(members)
      .where(and(eq(members.id, memberId), eq(members.tenantId, req.tenantId!)))
      .for("update");
    if (!member) return undefined;

    // These rows have member references without reliable cascading behavior in
    // every existing database. Clear them explicitly before deleting the member.
    await tx.execute(sql`
      DELETE FROM purchase_point_adjustments
      WHERE tenant_id = ${req.tenantId!} AND member_id = ${memberId}
    `);
    await tx.execute(sql`
      DELETE FROM shift4_events
      WHERE tenant_id = ${req.tenantId!} AND member_id = ${memberId}
    `);
    await tx
      .delete(members)
      .where(and(eq(members.id, memberId), eq(members.tenantId, req.tenantId!)));

    // Keep a staff audit record even though member-owned records are removed.
    await audit(tx, req, "member.deleted", "member", memberId);
    return memberId;
  });
  if (!deletedMemberId) {
    res.status(404).json({ error: "MEMBER_NOT_FOUND", message: "Member not found." });
    return;
  }
  res.status(204).end();
});

router.get("/admin/plans", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const mode = await getTenantMode(req.tenantId!);
  res.json({ plans: await db.select().from(plans).where(and(eq(plans.tenantId, req.tenantId!), eq(plans.program, mode))).orderBy(asc(plans.sortOrder), asc(plans.name)) });
});

router.get("/admin/plans/:id", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const plan = await db.query.plans.findFirst({ where: and(eq(plans.id, idParam(req.params.id)), eq(plans.tenantId, req.tenantId!)) });
  if (!plan) {
    res.status(404).json({ error: "PLAN_NOT_FOUND", message: "Plan not found." });
    return;
  }
  res.json({ plan });
});

router.post("/admin/plans", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const parsed = planSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const { confirmBenefitKeyChange: _, ...data } = parsed.data;
  const program = await getTenantMode(req.tenantId!);
  if (program === "club" && data.benefits.some(benefit => benefit.type === "countable")) {
    res.status(400).json({ error: "CLUB_BENEFITS_DISPLAY_ONLY", message: "Club benefits are descriptive only; no redemption allowances are supported." });
    return;
  }
  const [plan] = await db.insert(plans).values({ ...data, program, benefits: data.benefits as PlanBenefit[], tenantId: req.tenantId! }).returning();
  res.status(201).json({ plan });
});

router.patch("/admin/plans/:id", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const parsed = planSchema.partial().safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const planId = idParam(req.params.id);
  const existing = await db.query.plans.findFirst({ where: and(eq(plans.id, planId), eq(plans.tenantId, req.tenantId!)) });
  if (!existing) {
    res.status(404).json({ error: "PLAN_NOT_FOUND", message: "Plan not found." });
    return;
  }
  const nextBenefits = parsed.data.benefits;
  if (existing.program === "club" && nextBenefits?.some(benefit => benefit.type === "countable")) {
    res.status(400).json({ error: "CLUB_BENEFITS_DISPLAY_ONLY", message: "Club benefits are descriptive only; no redemption allowances are supported." });
    return;
  }
  if (nextBenefits) {
    const nextKeys = new Set(nextBenefits.map((benefit) => benefit.key));
    const changedKeys = existing.benefits.map((benefit) => benefit.key).filter((key) => !nextKeys.has(key));
    if (changedKeys.length > 0) {
      const usage = await db
        .selectDistinct({ benefitKey: redemptions.benefitKey })
        .from(redemptions)
        .innerJoin(
          memberships,
          and(
            eq(memberships.id, redemptions.membershipId),
            eq(memberships.tenantId, redemptions.tenantId),
          ),
        )
        .where(and(
          eq(memberships.planId, planId),
          eq(redemptions.tenantId, req.tenantId!),
          inArray(redemptions.benefitKey, changedKeys),
        ));
      const usedKeys = usage.map((row) => row.benefitKey);
      if (usedKeys.length > 0 && !parsed.data.confirmBenefitKeyChange) {
        res.status(409).json({
          error: "BENEFIT_KEY_HISTORY_WARNING",
          message: "Benefit keys are permanent identifiers. Changing these keys will disconnect historical redemption labels.",
          warning: { usedKeys, requiresConfirmation: true },
        });
        return;
      }
    }
  }
  const { confirmBenefitKeyChange: _, benefits, ...rest } = parsed.data;
  const [plan] = await db.update(plans).set({
    ...rest,
    ...(benefits ? { benefits: benefits as PlanBenefit[] } : {}),
  }).where(and(eq(plans.id, planId), eq(plans.tenantId, req.tenantId!))).returning();
  res.json({ plan });
});

router.delete("/admin/plans/:id", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const [plan] = await db.update(plans).set({ active: false }).where(
    and(eq(plans.id, idParam(req.params.id)), eq(plans.tenantId, req.tenantId!)),
  ).returning({ id: plans.id });
  if (!plan) {
    res.status(404).json({ error: "PLAN_NOT_FOUND", message: "Plan not found." });
    return;
  }
  res.status(204).end();
});

router.get("/admin/locations", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  res.json({ locations: await db.select().from(locations).where(eq(locations.tenantId, req.tenantId!)).orderBy(asc(locations.sortOrder), asc(locations.name)) });
});

router.get("/admin/locations/:id", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const location = await db.query.locations.findFirst({ where: and(eq(locations.id, idParam(req.params.id)), eq(locations.tenantId, req.tenantId!)) });
  if (!location) {
    res.status(404).json({ error: "LOCATION_NOT_FOUND", message: "Location not found." });
    return;
  }
  const schedule = await db.select().from(locationSchedule).where(
    and(eq(locationSchedule.locationId, location.id), eq(locationSchedule.tenantId, req.tenantId!)),
  ).orderBy(asc(locationSchedule.weekday), asc(locationSchedule.startTime));
  res.json({ location, schedule });
});

router.post("/admin/locations", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const parsed = locationSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const [location] = await db.insert(locations).values({ ...parsed.data, tenantId: req.tenantId! }).returning();
  res.status(201).json({ location });
});

router.patch("/admin/locations/:id", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const parsed = locationSchema.partial().safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const [location] = await db.update(locations).set(parsed.data).where(
    and(eq(locations.id, idParam(req.params.id)), eq(locations.tenantId, req.tenantId!)),
  ).returning();
  if (!location) {
    res.status(404).json({ error: "LOCATION_NOT_FOUND", message: "Location not found." });
    return;
  }
  res.json({ location });
});

router.delete("/admin/locations/:id", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const [location] = await db.update(locations).set({ active: false }).where(
    and(eq(locations.id, idParam(req.params.id)), eq(locations.tenantId, req.tenantId!)),
  ).returning({ id: locations.id });
  if (!location) {
    res.status(404).json({ error: "LOCATION_NOT_FOUND", message: "Location not found." });
    return;
  }
  res.status(204).end();
});

router.post("/admin/locations/:id/schedule", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const parsed = z.array(scheduleSchema).max(28).safeParse(req.body?.schedule);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const locationId = idParam(req.params.id);
  const location = await db.query.locations.findFirst({ where: and(eq(locations.id, locationId), eq(locations.tenantId, req.tenantId!)) });
  if (!location) {
    res.status(404).json({ error: "LOCATION_NOT_FOUND", message: "Location not found." });
    return;
  }
  if (location.kind !== "mobile") {
    res.status(400).json({ error: "SCHEDULE_REQUIRES_MOBILE_LOCATION", message: "Weekly schedules apply only to mobile locations." });
    return;
  }
  const schedule = await db.transaction(async (tx) => {
    await tx.delete(locationSchedule).where(and(eq(locationSchedule.locationId, locationId), eq(locationSchedule.tenantId, req.tenantId!)));
    if (parsed.data.length === 0) return [];
    return tx.insert(locationSchedule).values(parsed.data.map((entry) => ({
      ...entry,
      tenantId: req.tenantId!,
      locationId,
    }))).returning();
  });
  res.json({ schedule });
});

router.get("/admin/staff", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const rows = await db.select({
    id: staffUsers.id,
    email: staffUsers.email,
    name: staffUsers.name,
    role: staffUsers.role,
    permissions: staffUsers.permissions,
    active: staffUsers.active,
    lastLoginAt: staffUsers.lastLoginAt,
  }).from(staffUsers).where(eq(staffUsers.tenantId, req.tenantId!)).orderBy(asc(staffUsers.name));
  res.json({ staff: rows });
});

router.get("/admin/staff/:id", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const staff = await db.query.staffUsers.findFirst({
    columns: { passwordHash: false, pinHash: false },
    where: and(eq(staffUsers.id, idParam(req.params.id)), eq(staffUsers.tenantId, req.tenantId!)),
  });
  if (!staff) {
    res.status(404).json({ error: "STAFF_NOT_FOUND", message: "Staff user not found." });
    return;
  }
  res.json({ staff });
});

router.post("/admin/staff", requireStaff("owner"), async (req: TenantRequest, res): Promise<void> => {
  const parsed = staffSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const { temporaryPassword, ...data } = parsed.data;
  const [staff] = await db.insert(staffUsers).values({
    ...data,
    tenantId: req.tenantId!,
    passwordHash: await bcrypt.hash(temporaryPassword, 12),
  }).returning({ id: staffUsers.id, email: staffUsers.email, name: staffUsers.name, role: staffUsers.role, permissions: staffUsers.permissions, active: staffUsers.active });
  res.status(201).json({ staff });
});

router.patch("/admin/staff/:id", requireStaff("owner"), async (req: TenantRequest, res): Promise<void> => {
  const parsed = z.object({
    name: z.string().trim().min(1).max(160).optional(),
    role: z.enum(["owner", "manager", "staff"]).optional(),
    permissions: z.record(z.boolean()).optional(),
    active: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const [staff] = await db.update(staffUsers).set(parsed.data).where(
    and(eq(staffUsers.id, idParam(req.params.id)), eq(staffUsers.tenantId, req.tenantId!)),
  ).returning({ id: staffUsers.id, email: staffUsers.email, name: staffUsers.name, role: staffUsers.role, permissions: staffUsers.permissions, active: staffUsers.active });
  if (!staff) {
    res.status(404).json({ error: "STAFF_NOT_FOUND", message: "Staff user not found." });
    return;
  }
  res.json({ staff });
});

router.post("/admin/staff/:id/reset-pin", requireStaff("owner"), async (req: TenantRequest, res): Promise<void> => {
  const parsed = z.object({ pin: z.string().regex(/^\d{4,8}$/) }).safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const [staff] = await db.update(staffUsers).set({ pinHash: await bcrypt.hash(parsed.data.pin, 12) }).where(
    and(eq(staffUsers.id, idParam(req.params.id)), eq(staffUsers.tenantId, req.tenantId!)),
  ).returning({ id: staffUsers.id });
  if (!staff) {
    res.status(404).json({ error: "STAFF_NOT_FOUND", message: "Staff user not found." });
    return;
  }
  res.status(204).end();
});

router.post("/admin/staff/:id/reset-password", requireStaff("owner"), async (req: TenantRequest, res): Promise<void> => {
  const parsed = z.object({ password: z.string().min(12).max(200) }).safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  // A new password ends every session signed in with the old one (requireStaff compares versions).
  const [staff] = await db.update(staffUsers).set({
    passwordHash: await bcrypt.hash(parsed.data.password, 12),
    passwordVersion: sql`${staffUsers.passwordVersion} + 1`,
  }).where(
    and(eq(staffUsers.id, idParam(req.params.id)), eq(staffUsers.tenantId, req.tenantId!)),
  ).returning({ id: staffUsers.id, passwordVersion: staffUsers.passwordVersion });
  if (!staff) {
    res.status(404).json({ error: "STAFF_NOT_FOUND", message: "Staff user not found." });
    return;
  }
  // Someone resetting their own password stays signed in on this device.
  if (staff.id === req.session.staffUserId) req.session.staffPasswordVersion = staff.passwordVersion;
  res.status(204).end();
});

// Business settings an owner manages. Program settings (mode, words, tabs, flags, modules) are set by Tenvo
// on the platform client page (PUT /api/platform/tenants/:id/settings) and only shown here.
const PLATFORM_SETTINGS = ["operatingMode", "vocabulary", "features", "tabs", "orderingMode"];
const businessSettingsSchema = z.object({
  name: z.string().trim().min(2).max(100),
  homeLayout,
}).partial().strict();

router.get("/admin/settings", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, req.tenantId!) });
  if (!tenant) {
    res.status(404).json({ error: "TENANT_NOT_FOUND", message: "Tenant not found." });
    return;
  }
  res.json({
    settings: {
      name: tenant.name,
      homeLayout: tenant.homeLayout,
      operatingMode: tenant.operatingMode,
      modules: enabledModules(tenant.features),
      coldBeer: Boolean((tenant.features as Record<string, any> | null)?.coldBeer?.directory),
      stripe: {
        connected: Boolean(tenant.stripeAccountId),
        onboardingComplete: tenant.stripeOnboardingComplete,
        accountId: tenant.stripeAccountId ? `…${tenant.stripeAccountId.slice(-4)}` : null,
      },
    },
  });
});

router.patch("/admin/settings", requireStaff("owner"), async (req: TenantRequest, res): Promise<void> => {
  const platformFields = Object.keys(req.body ?? {}).filter((k) => PLATFORM_SETTINGS.includes(k));
  if (platformFields.length) {
    res.status(403).json({
      error: "PLATFORM_MANAGED_SETTING",
      message: "Tenvo sets the program, member-app words, tabs and features for this business. Ask Tenvo to change them.",
      fields: platformFields,
    });
    return;
  }
  const parsed = businessSettingsSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  if (!Object.keys(parsed.data).length) return invalid(res, { body: "Send a business name or home layout." });
  const [tenant] = await db.update(tenants).set({
    ...parsed.data,
    updatedAt: new Date(),
    configVersion: sql`${tenants.configVersion} + 1`,
  }).where(eq(tenants.id, req.tenantId!)).returning({ name: tenants.name, homeLayout: tenants.homeLayout });
  res.json({ settings: tenant });
});

router.get("/admin/reports/:report", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const range = dateRange(req, res);
  if (!range) return;
  const report = idParam(req.params.report);
  const locationId = typeof req.query.locationId === "string" ? req.query.locationId : undefined;
  const benefitKey = typeof req.query.benefitKey === "string" ? req.query.benefitKey.trim() : undefined;
  const status = typeof req.query.status === "string" ? req.query.status.trim() : undefined;
  const expiringDaysRaw = typeof req.query.expiringDays === "string" ? Number(req.query.expiringDays) : undefined;
  if (locationId && !uuid.safeParse(locationId).success) {
    invalid(res, { locationId: "Must be a UUID." });
    return;
  }
  if (benefitKey && !/^[a-z0-9_-]{1,80}$/.test(benefitKey)) {
    invalid(res, { benefitKey: "Must be a valid benefit key." });
    return;
  }
  if (status && !["active", "canceled", "past_due", "expired"].includes(status)) {
    invalid(res, { status: "Unsupported membership status." });
    return;
  }
  if (expiringDaysRaw !== undefined &&
      (!Number.isInteger(expiringDaysRaw) || expiringDaysRaw < 0 || expiringDaysRaw > 3650)) {
    invalid(res, { expiringDays: "Must be an integer from 0 to 3650." });
    return;
  }
  const locationFilter = locationId ? sql` AND r.location_id = ${locationId}` : sql``;
  const benefitFilter = benefitKey ? sql` AND r.benefit_key = ${benefitKey}` : sql``;
  const membershipStatusFilter = status ? sql` AND ms.status = ${status}` : sql``;
  let result;
  if (report === "active-memberships") {
    result = await db.execute(sql`
      SELECT series.day::date AS period,
        count(ms.id) FILTER (WHERE ms.created_at <= series.day AND (ms.canceled_at IS NULL OR ms.canceled_at > series.day))::int AS active_memberships
      FROM generate_series(${range.start}::timestamptz, ${range.end}::timestamptz, interval '1 day') AS series(day)
      LEFT JOIN memberships ms ON ms.tenant_id = ${req.tenantId!} AND ms.created_at <= series.day
      GROUP BY 1 ORDER BY 1
    `);
  } else if (report === "membership-changes") {
    result = await db.execute(sql`
      SELECT date_trunc('day', bucket_at)::date AS period,
        count(*) FILTER (WHERE kind = 'new')::int AS new_memberships,
        count(*) FILTER (WHERE kind = 'churned')::int AS churned_memberships
      FROM (
        SELECT created_at AS bucket_at, 'new' AS kind FROM memberships
          WHERE tenant_id = ${req.tenantId!} AND created_at BETWEEN ${range.start} AND ${range.end}
        UNION ALL
        SELECT canceled_at AS bucket_at, 'churned' AS kind FROM memberships
          WHERE tenant_id = ${req.tenantId!} AND canceled_at BETWEEN ${range.start} AND ${range.end}
      ) changes GROUP BY 1 ORDER BY 1
    `);
  } else if (report === "redemptions-by-benefit") {
    result = await db.execute(sql`
      SELECT benefit_key, count(*)::int AS redemption_count, sum(quantity)::int AS quantity
      FROM redemptions r WHERE r.tenant_id = ${req.tenantId!} AND r.redeemed_at BETWEEN ${range.start} AND ${range.end}
        ${locationFilter} ${benefitFilter}
      GROUP BY benefit_key ORDER BY redemption_count DESC, benefit_key
    `);
  } else if (report === "redemption-cost") {
    result = await db.execute(sql`
      SELECT r.benefit_key, count(*)::int AS redemption_count,
        0::int AS estimated_cost_cents
      FROM redemptions r
      WHERE r.tenant_id = ${req.tenantId!} AND r.redeemed_at BETWEEN ${range.start} AND ${range.end}
        ${locationFilter} ${benefitFilter}
      GROUP BY r.benefit_key ORDER BY redemption_count DESC, r.benefit_key
    `);
  } else if (report === "visits-by-location") {
    result = await db.execute(sql`
      SELECT l.id AS location_id, l.name AS location_name, count(r.id)::int AS visits
      FROM locations l
      LEFT JOIN redemptions r ON r.location_id = l.id AND r.tenant_id = l.tenant_id
        AND r.redeemed_at BETWEEN ${range.start} AND ${range.end}
      WHERE l.tenant_id = ${req.tenantId!}
      GROUP BY l.id, l.name ORDER BY visits DESC, l.name
    `);
  } else if (report === "revenue-by-plan") {
    result = await db.execute(sql`
      SELECT p.id AS plan_id, p.name AS plan_name,
        count(ms.id)::int AS membership_count,
        COALESCE(sum(CASE WHEN ms.payment_source = 'comp' THEN 0 ELSE p.price_cents END), 0)::int AS revenue_cents
      FROM plans p
      LEFT JOIN memberships ms ON ms.plan_id = p.id AND ms.tenant_id = p.tenant_id
        AND ms.created_at BETWEEN ${range.start} AND ${range.end}
      WHERE p.tenant_id = ${req.tenantId!}
      GROUP BY p.id, p.name ORDER BY revenue_cents DESC, p.name
    `);
  } else if (report === "members-at-risk" || report === "at-risk-members") {
    const cutoff = new Date(range.end.getTime() - 30 * 86_400_000);
    result = await db.execute(sql`
      SELECT m.id AS member_id, m.name, m.email, max(r.redeemed_at) AS last_redemption_at
      FROM members m
      JOIN memberships ms ON ms.member_id = m.id AND ms.tenant_id = m.tenant_id AND ms.status = 'active'
      LEFT JOIN redemptions r ON r.member_id = m.id AND r.tenant_id = m.tenant_id
        AND r.redeemed_at BETWEEN ${range.start} AND ${range.end}
      WHERE m.tenant_id = ${req.tenantId!} AND m.status = 'active'
      GROUP BY m.id, m.name, m.email
      HAVING max(r.redeemed_at) IS NULL OR max(r.redeemed_at) < ${cutoff}
      ORDER BY last_redemption_at ASC NULLS FIRST, m.name
    `);
  } else if (report === "recent-redemptions") {
    result = await db.execute(sql`
      SELECT r.id AS redemption_id, r.redeemed_at, r.member_id, m.name AS member_name,
        r.membership_id, r.location_id, l.name AS location_name, r.benefit_key,
        r.quantity, r.source, r.idempotency_key, r.staff_user_id, s.name AS staff_name
      FROM redemptions r
      JOIN members m ON m.id = r.member_id AND m.tenant_id = r.tenant_id
      LEFT JOIN locations l ON l.id = r.location_id AND l.tenant_id = r.tenant_id
      LEFT JOIN staff_users s ON s.id = r.staff_user_id AND s.tenant_id = r.tenant_id
      WHERE r.tenant_id = ${req.tenantId!} AND r.redeemed_at BETWEEN ${range.start} AND ${range.end}
        ${locationFilter} ${benefitFilter}
      ORDER BY r.redeemed_at DESC, r.id DESC
    `);
  } else if (report === "memberships-by-status") {
    result = await db.execute(sql`
      SELECT ms.status, count(*)::int AS membership_count
      FROM memberships ms
      WHERE ms.tenant_id = ${req.tenantId!}
        AND ms.created_at BETWEEN ${range.start} AND ${range.end}
        ${membershipStatusFilter}
      GROUP BY ms.status ORDER BY ms.status
    `);
  } else if (report === "expiring-memberships") {
    const days = expiringDaysRaw ?? 30;
    const until = new Date(range.end.getTime() + days * 86_400_000);
    result = await db.execute(sql`
      SELECT ms.id AS membership_id, ms.member_id, m.name AS member_name, m.email,
        ms.status, ms.current_period_end, p.id AS plan_id, p.name AS plan_name
      FROM memberships ms
      JOIN members m ON m.id = ms.member_id AND m.tenant_id = ms.tenant_id
      JOIN plans p ON p.id = ms.plan_id AND p.tenant_id = ms.tenant_id
      WHERE ms.tenant_id = ${req.tenantId!}
        AND ms.current_period_end BETWEEN ${range.start} AND ${until}
        ${membershipStatusFilter}
      ORDER BY ms.current_period_end ASC, m.name
    `);
  } else {
    res.status(404).json({ error: "REPORT_NOT_FOUND", message: "Report not found." });
    return;
  }
  sendRows(req, res, result.rows as DbRow[]);
});

export default router;