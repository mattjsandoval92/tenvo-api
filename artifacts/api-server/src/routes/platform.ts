import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@workspace/db";
import { tenants, adminAuditLogs } from "@workspace/db/schema";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";

const router: IRouter = Router();
router.get("/platform/tenants", requireStaff("platform_admin"), async (_req, res) => {
  const result = await db.execute(sql`SELECT t.id, t.name, t.slug, t.status,
    (SELECT count(*)::int FROM members m WHERE m.tenant_id=t.id) AS members,
    (SELECT count(*)::int FROM staff_users s WHERE s.tenant_id=t.id AND s.active=true) AS staff,
    (SELECT count(*)::int FROM memberships m WHERE m.tenant_id=t.id AND m.status='active') AS memberships
    FROM tenants t ORDER BY t.name`);
  res.json({ tenants: result.rows });
});
router.post("/platform/tenants", requireStaff("platform_admin"), async (req: TenantRequest, res) => {
  const parsed = z.object({name:z.string().trim().min(2).max(100), slug:z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60)}).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({message:"Enter a client name and a lowercase URL slug."}); return; }
  const tenant = await db.transaction(async tx => {
    const [created] = await tx.insert(tenants).values(parsed.data).onConflictDoNothing({target:tenants.slug}).returning();
    if (!created) return null;
    await tx.insert(adminAuditLogs).values({tenantId:created.id,staffUserId:req.session.staffUserId!,action:"tenant.created",entityType:"tenant",entityId:created.id,details:{slug:created.slug}});
    return {id:created.id,name:created.name,slug:created.slug,status:created.status};
  });
  if (!tenant) { res.status(409).json({message:"That client slug already exists."}); return; }
  res.status(201).json({tenant});
});
export default router;
