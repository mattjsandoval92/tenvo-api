import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { requireMember, requireStaff, type AuthenticatedMemberRequest } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { redeem } from "../server/services/entitlements";
import { db } from "@workspace/db";
import { requireLoyaltyMode } from "../server/services/tenant-mode";

const router: IRouter = Router();
const rows = <T>(result: { rows: unknown[] }) => result.rows as T[];
router.use(["/me/entitlements", "/me/pass", "/me/redemptions"], requireMember, requireLoyaltyMode);
router.use(["/staff/redeem", "/staff/member-lookup", "/staff/pass"], requireStaff(), requireLoyaltyMode);

router.get("/me/membership", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const result = await db.execute(sql`SELECT * FROM memberships WHERE tenant_id = ${req.tenantId} AND member_id = ${req.memberId} ORDER BY current_period_end DESC LIMIT 1`);
  res.json({ membership: rows<Record<string, unknown>>(result)[0] ?? null });
});

router.get("/me/entitlements", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const result = await db.execute(sql`
    SELECT e.* FROM entitlements e JOIN memberships m ON m.id = e.membership_id
    WHERE e.tenant_id = ${req.tenantId} AND m.member_id = ${req.memberId}
    ORDER BY e.period_end DESC
  `);
  res.json({ entitlements: rows<Record<string, unknown>>(result) });
});

router.get("/me/pass", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const result = await db.execute(sql`SELECT * FROM passes WHERE tenant_id = ${req.tenantId} AND member_id = ${req.memberId} LIMIT 1`);
  res.json({ pass: rows<Record<string, unknown>>(result)[0] ?? null });
});

router.get("/me/redemptions", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const result = await db.execute(sql`
    SELECT * FROM redemptions WHERE tenant_id = ${req.tenantId} AND member_id = ${req.memberId}
    ORDER BY redeemed_at DESC
  `);
  res.json({ redemptions: rows<Record<string, unknown>>(result) });
});

router.post("/staff/redeem", requireStaff(), async (req: TenantRequest, res) => {
  const tenantId = req.tenantId!;
  const body = req.body ?? {};
  const quantity = Number(body.quantity ?? 1);
  const benefitKey = typeof body.benefitKey === "string" ? body.benefitKey : "";
  const locationId = typeof body.locationId === "string" ? body.locationId : "";
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  if (!benefitKey || !locationId || !idempotencyKey || !Number.isInteger(quantity) || quantity < 1) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "benefitKey, locationId, idempotencyKey, and a positive quantity are required." });
    return;
  }
  const location = await db.execute(sql`SELECT id FROM locations WHERE id = ${locationId} AND tenant_id = ${tenantId} AND active = true`);
  if (!rows(location)[0]) {
    res.status(400).json({ error: "INVALID_LOCATION", message: "An active tenant location is required." });
    return;
  }
  let membershipId = typeof body.membershipId === "string" ? body.membershipId : "";
  if (!membershipId && typeof body.publicId === "string") {
    const pass = await db.execute(sql`
      SELECT m.id FROM passes p JOIN memberships m ON m.member_id = p.member_id AND m.tenant_id = p.tenant_id
      WHERE p.tenant_id = ${tenantId} AND p.public_id = ${body.publicId} AND m.status = 'active'
      ORDER BY m.current_period_end DESC LIMIT 1
    `);
    membershipId = (rows<{ id: string }>(pass)[0]?.id) ?? "";
  }
  if (!membershipId) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "membershipId or publicId is required." });
    return;
  }
  const result = await redeem(tenantId, {
    membershipId, benefitKey, quantity, locationId, idempotencyKey,
    staffUserId: req.principal?.staffUserId,
    deviceLabel: typeof body.deviceLabel === "string" ? body.deviceLabel : null,
    note: typeof body.note === "string" ? body.note : null,
    source: body.source === "scan" || body.source === "offline_sync" ? body.source : "manual",
    occurredAt: body.occurredAt ? new Date(body.occurredAt) : undefined,
  });
  res.status(result.ok ? 200 : 409).json(result);
});

router.get("/staff/locations", requireStaff(), async (req: TenantRequest, res) => {
  const result = await db.execute(sql`
    SELECT id, name, kind, true AS active
    FROM locations
    WHERE tenant_id = ${req.tenantId!} AND active = true
    ORDER BY sort_order, name
  `);
  res.json({ locations: rows<Record<string, unknown>>(result) });
});

router.get("/staff/member-lookup", requireStaff(), async (req: TenantRequest, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!query) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "A phone number, email, or pass ID is required." });
    return;
  }
  const memberResult = await db.execute(sql`
    SELECT
      m.id,
      m.name,
      m.email,
      m.phone,
      m.status,
      p.public_id AS "publicId"
    FROM members m
    LEFT JOIN passes p ON p.member_id = m.id AND p.tenant_id = m.tenant_id
    WHERE m.tenant_id = ${req.tenantId!}
      AND (
        lower(COALESCE(m.email, '')) = lower(${query})
        OR (
          regexp_replace(${query}, '[^0-9]', '', 'g') <> ''
          AND regexp_replace(COALESCE(m.phone, ''), '[^0-9]', '', 'g') = regexp_replace(${query}, '[^0-9]', '', 'g')
        )
        OR lower(COALESCE(p.public_id, '')) = lower(${query})
      )
    LIMIT 1
  `);
  const member = rows<{
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    status: string;
    publicId: string | null;
  }>(memberResult)[0];
  if (!member) {
    res.status(404).json({ error: "MEMBER_NOT_FOUND", message: "No member matched that phone number, email, or pass ID." });
    return;
  }
  const membershipResult = await db.execute(sql`
    SELECT
      ms.id,
      ms.status,
      ms.current_period_start AS "currentPeriodStart",
      ms.current_period_end AS "currentPeriodEnd",
      p.name AS "planName",
      p.benefits
    FROM memberships ms
    JOIN plans p ON p.id = ms.plan_id AND p.tenant_id = ms.tenant_id
    WHERE ms.tenant_id = ${req.tenantId!} AND ms.member_id = ${member.id}
    ORDER BY (ms.status = 'active') DESC, ms.current_period_end DESC
    LIMIT 1
  `);
  const membership = rows<{
    id: string;
    status: string;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    planName: string;
    benefits: Array<{ key: string; quantity?: number }>;
  }>(membershipResult)[0] ?? null;
  const entitlementResult = membership
    ? await db.execute(sql`
        SELECT
          id,
          period_start AS "periodStart",
          period_end AS "periodEnd",
          balances
        FROM entitlements
        WHERE tenant_id = ${req.tenantId!} AND membership_id = ${membership.id}
        ORDER BY period_end DESC
        LIMIT 1
      `)
    : { rows: [] };
  const entitlement = rows<{
    id: string;
    periodStart: Date;
    periodEnd: Date;
    balances: Record<string, { remaining: number }>;
  }>(entitlementResult)[0];
  const entitlements = entitlement
    ? Object.entries(entitlement.balances).map(([benefitKey, balance]) => ({
        id: `${entitlement.id}:${benefitKey}`,
        benefitKey,
        quantityTotal: membership?.benefits.find((benefit) => benefit.key === benefitKey)?.quantity ?? balance.remaining,
        quantityRemaining: balance.remaining,
        periodStart: entitlement.periodStart,
        periodEnd: entitlement.periodEnd,
      }))
    : [];
  const recentRedemptionsResult = await db.execute(sql`
    SELECT r.id, r.membership_id AS "membershipId", r.benefit_key AS "benefitKey",
      r.quantity, r.redeemed_at AS "redeemedAt", r.source, r.idempotency_key AS "idempotencyKey",
      l.id AS "locationId", l.name AS "locationName",
      s.id AS "staffId", s.name AS "staffName"
    FROM redemptions r
    LEFT JOIN locations l ON l.id = r.location_id AND l.tenant_id = r.tenant_id
    LEFT JOIN staff_users s ON s.id = r.staff_user_id AND s.tenant_id = r.tenant_id
    WHERE r.tenant_id = ${req.tenantId!} AND r.member_id = ${member.id}
    ORDER BY r.redeemed_at DESC
    LIMIT 20
  `);
  res.json({
    member,
    membership: membership ? { ...membership, benefits: undefined } : null,
    entitlements,
    recentRedemptions: rows<Record<string, unknown>>(recentRedemptionsResult),
  });
});

router.get("/staff/pass/:publicId", requireStaff(), async (req: TenantRequest, res) => {
  const result = await db.execute(sql`
    SELECT p.*, m.id AS membership_id, m.status AS membership_status
    FROM passes p LEFT JOIN memberships m ON m.member_id = p.member_id AND m.tenant_id = p.tenant_id
    WHERE p.tenant_id = ${req.tenantId!} AND p.public_id = ${req.params.publicId}
    ORDER BY m.current_period_end DESC NULLS LAST LIMIT 1
  `);
  const pass = rows<Record<string, unknown>>(result)[0];
  if (!pass) {
    res.status(404).json({ error: "PASS_NOT_FOUND", message: "Pass not found." });
    return;
  }
  res.json({ pass });
});

export default router;