import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
const router: IRouter = Router();
router.get("/admin/overview", requireStaff("manager"), async (req: TenantRequest, res) => {
  const id = req.tenantId!;
  const [summary, members, activity] = await Promise.all([
    db.execute(sql`SELECT t.name,
      (SELECT count(*)::int FROM members m WHERE m.tenant_id=t.id) AS members,
      (SELECT count(*)::int FROM memberships m WHERE m.tenant_id=t.id AND m.status='active') AS memberships,
      (SELECT count(*)::int FROM redemptions r WHERE r.tenant_id=t.id AND r.redeemed_at >= date_trunc('month',now() AT TIME ZONE t.timezone) AT TIME ZONE t.timezone) AS redemptions,
      (SELECT count(*)::int FROM staff_users s WHERE s.tenant_id=t.id AND s.active=true) AS staff
      FROM tenants t WHERE t.id=${id}`),
    db.execute(sql`SELECT id,name,email,status FROM members WHERE tenant_id=${id} ORDER BY created_at DESC LIMIT 6`),
    db.execute(sql`SELECT r.id,r.benefit_key,r.quantity,r.redeemed_at,m.name
      FROM redemptions r JOIN members m ON m.id=r.member_id AND m.tenant_id=r.tenant_id
      WHERE r.tenant_id=${id} ORDER BY r.redeemed_at DESC LIMIT 10`),
  ]);
  const row = summary.rows[0];
  if (!row) { res.status(404).json({message:"Workspace not found."}); return; }
  res.json({tenant:{name:row.name}, metrics:{members:row.members,memberships:row.memberships,redemptions:row.redemptions,staff:row.staff},members:members.rows,activity:activity.rows});
});
export default router;
