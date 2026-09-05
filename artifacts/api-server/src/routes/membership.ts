import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { requireMember, requireStaff, type AuthenticatedMemberRequest } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { redeem } from "../server/services/entitlements";
import { db } from "@workspace/db";

const router: IRouter = Router();
const rows = <T>(result: { rows: unknown[] }) => result.rows as T[];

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