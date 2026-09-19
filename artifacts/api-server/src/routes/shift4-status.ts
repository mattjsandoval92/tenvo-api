import { Router } from "express";
import { pool } from "@workspace/db";
import {
  requireStaff,
  requireMember,
  type AuthenticatedMemberRequest,
} from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import type { LedgerState } from "../server/pos/shift4/local-ledger";
const router = Router();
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
  const activity = await pool.query(
    "SELECT id,operation,earned_units,spent_units,created_at FROM shift4_events WHERE tenant_id=$1 AND member_id=$2 AND outcome='applied' ORDER BY created_at DESC LIMIT 50",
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
    })),
    ...adjustments.rows,
  ].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)).slice(0, 100);
  res.set("Cache-Control", "no-store");
  res.json({
    balance: units / 100,
    lifetimePoints: (state?.purchases || []).reduce((sum, [, purchase]) => sum + (purchase.member === member.memberId && !purchase.voided ? purchase.earned : 0), 0) / 100,
    pointsPerDollar: 1,
    source: "purchase-ledger",
    history,
    activity: history,
  });
});
export default router;