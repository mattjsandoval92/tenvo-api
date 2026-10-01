import { Router } from "express";
import { pool } from "@workspace/db";
import {
  requireStaff,
  requireMember,
  type AuthenticatedMemberRequest,
} from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import type { LedgerState } from "../server/pos/shift4/local-ledger";
import { requireLoyaltyMode } from "../server/services/tenant-mode";
const router = Router();
router.use("/member/points", requireMember, requireLoyaltyMode);
router.use("/admin/integrations/shift4", requireStaff("manager"), requireLoyaltyMode);
const rewardCatalog = [
  { id: "fries", sku: "FRIES", name: "Fries", points: 150, active: true },
  { id: "classic-burger", sku: "CLASSIC_BURGER", name: "Classic Burger", points: 300, active: true },
] as const;
router.get(
  "/admin/integrations/shift4",
  requireStaff("manager"),
  async (req: TenantRequest, res) => {
    const [connections, events] = await Promise.all([
      pool.query(
        "SELECT store_id,enabled,certified,installed,last_success_at,last_failure_at,last_error FROM shift4_connections WHERE tenant_id=$1 ORDER BY store_id",
        [req.tenantId],
      ),
      pool.query(
        "SELECT id,store_id,operation,outcome,code,member_id,purchase_id,earned_units,spent_units,created_at FROM shift4_events WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 50",
        [req.tenantId],
      ),
    ]);
    res.json({
      enabled: process.env.SHIFT4_ENABLED === "true",
      credentialsConfigured: Boolean(
        process.env.SHIFT4_CLIENT_ID && process.env.SHIFT4_CLIENT_SECRET,
      ),
      connections: connections.rows,
      events: events.rows,
    });
  },
);
router.get("/member/points", requireMember, async (req, res) => {
  const member = req as AuthenticatedMemberRequest;
  const result = await pool.query(
    "SELECT state FROM shift4_ledgers WHERE tenant_id=$1",
    [member.tenantId],
  );
  const state = result.rows[0]?.state as LedgerState | undefined;
  const units =
    state?.balances.find(
      ([key]) => key === JSON.stringify([member.tenantId, member.memberId]),
    )?.[1] ?? 0;
  const lifetime = await pool.query(
    `SELECT COALESCE(sum(COALESCE(earned_units::bigint,0)),0)::bigint AS earned
       FROM shift4_events
      WHERE tenant_id=$1 AND member_id=$2 AND outcome='applied'`,
    [member.tenantId, member.memberId],
  );
  const activity = await pool.query(
    `SELECT id::text,operation,earned_units::bigint,spent_units::bigint,created_at,
            NULL::text AS reward_id, NULL::text AS reward_name,
            NULL::uuid AS staff_user_id, NULL::uuid AS location_id
       FROM shift4_events
      WHERE tenant_id=$1 AND member_id=$2 AND outcome='applied'
     UNION ALL
     SELECT r.id::text, 'reward_redemption', NULL, r.points*100, r.created_at,
            r.reward_id, CASE r.reward_id WHEN 'fries' THEN 'Fries' WHEN 'classic-burger' THEN 'Classic Burger' ELSE r.reward_id END,
            r.staff_user_id, r.location_id
       FROM purchase_point_redemptions r
      WHERE r.tenant_id=$1 AND r.member_id=$2
      ORDER BY created_at DESC LIMIT 100`,
    [member.tenantId, member.memberId],
  );
  const adjustments = await pool.query(
    "SELECT id,delta_units / 100 AS delta,reason,created_at FROM purchase_point_adjustments WHERE tenant_id=$1 AND member_id=$2 ORDER BY created_at DESC LIMIT 100",
    [member.tenantId, member.memberId],
  );
  const history = [
    ...activity.rows.map((row) => ({
      id: row.id,
      delta: (Number(row.earned_units ?? 0) - Number(row.spent_units ?? 0)) / 100,
      reason: row.operation,
      created_at: row.created_at,
      rewardId: row.reward_id ?? undefined,
      rewardName: row.reward_name ?? undefined,
      pointsSpent: row.reward_id ? Number(row.spent_units ?? 0) / 100 : undefined,
      staffUserId: row.staff_user_id ?? undefined,
      locationId: row.location_id ?? undefined,
    })),
    ...adjustments.rows,
  ].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)).slice(0, 100);
  res.set("Cache-Control", "no-store");
  res.json({
    spendableBalance: units / 100,
    lifetimeEarned: Number(lifetime.rows[0]?.earned ?? 0) / 100,
    // Legacy aliases retained for existing clients.
    balance: units / 100,
    lifetimePoints: Number(lifetime.rows[0]?.earned ?? 0) / 100,
    pointsPerDollar: 1,
    source: "purchase-ledger",
    history,
    activity: history,
  });
});

/** Purchase-points catalog is deliberately separate from memberships/entitlements. */
router.get("/member/points/catalog", requireMember, async (req, res) => {
  const member = req as AuthenticatedMemberRequest;
  const tenant = await pool.query("SELECT slug FROM tenants WHERE id=$1", [member.tenantId]);
  if (tenant.rows[0]?.slug !== "hammer-burger") {
    res.status(404).json({ error: "PILOT_NOT_AVAILABLE", message: "Points rewards are not available for this tenant." });
    return;
  }
  const result = await pool.query("SELECT state FROM shift4_ledgers WHERE tenant_id=$1", [member.tenantId]);
  const state = result.rows[0]?.state as LedgerState | undefined;
  const units = state?.balances.find(
    ([key]) => key === JSON.stringify([member.tenantId, member.memberId]),
  )?.[1] ?? 0;
  const spendableBalance = units / 100;
  res.set("Cache-Control", "no-store");
  res.json({
    spendableBalance,
    catalog: rewardCatalog.map((reward) => ({
      ...reward,
      available: spendableBalance >= reward.points,
    })),
  });
});

router.get("/member/points/history", requireMember, async (req, res) => {
  const member = req as AuthenticatedMemberRequest;
  const result = await pool.query(
    `SELECT id::text, operation AS reason,
            (COALESCE(earned_units::bigint,0)-COALESCE(spent_units::bigint,0))/100 AS delta,
            created_at, NULL::text AS reward_id, NULL::text AS reward_name,
            NULL::int AS points_spent, NULL::uuid AS staff_user_id, NULL::uuid AS location_id
       FROM shift4_events
      WHERE tenant_id=$1 AND member_id=$2 AND outcome='applied'
      UNION ALL
      SELECT r.id::text, 'reward_redemption', -r.points, r.created_at, r.reward_id,
             CASE r.reward_id WHEN 'fries' THEN 'Fries' WHEN 'classic-burger' THEN 'Classic Burger' ELSE r.reward_id END,
             r.points, r.staff_user_id, r.location_id
        FROM purchase_point_redemptions r
       WHERE r.tenant_id=$1 AND r.member_id=$2
      ORDER BY created_at DESC LIMIT 100`,
    [member.tenantId, member.memberId],
  );
  res.set("Cache-Control", "no-store");
  res.json({ history: result.rows.map((row) => ({
    id: row.id,
    reason: row.reason,
    delta: Number(row.delta),
    created_at: row.created_at,
    rewardId: row.reward_id ?? undefined,
    rewardName: row.reward_name ?? undefined,
    pointsSpent: row.points_spent ?? undefined,
    staffUserId: row.staff_user_id ?? undefined,
    locationId: row.location_id ?? undefined,
  })) });
});
export default router;