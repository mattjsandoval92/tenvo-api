import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db, pool } from "@workspace/db";
import { tenants, adminAuditLogs } from "@workspace/db/schema";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { LIVE_CAPABILITIES } from "../cbt/core";

const router: IRouter = Router();
router.get("/platform/tenants", requireStaff("platform_admin"), async (_req, res) => {
  const result = await db.execute(sql`SELECT t.id, t.name, t.slug, t.status,
    (SELECT count(*)::int FROM members m WHERE m.tenant_id=t.id) AS members,
    (SELECT count(*)::int FROM staff_users s WHERE s.tenant_id=t.id AND s.active=true) AS staff,
    (SELECT count(*)::int FROM memberships m WHERE m.tenant_id=t.id AND m.status='active') AS memberships,
    COALESCE((t.features->'coldBeer'->>'directory')::boolean,false) AS cold_beer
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
// Enrols (or updates) a business in Cold Beer Tracker. Availability is a per-business setting, so this is
// the only switch: no environment flag and no reserved slug. Offers and the store stay sandbox-only.
const coldBeerInput = z.object({
  enabled: z.boolean(),
  capabilities: z.object({ directory: z.boolean().default(true), community: z.boolean().default(false) }).strict().default({ directory: true, community: false }),
  website: z.string().trim().url().max(200).optional(),
  // Optional allow-list of owner dashboard sections for this business. Omit to leave the menu unchanged.
  adminSections: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,30}$/)).max(40).nullable().optional(),
}).strict();
router.put("/platform/tenants/:id/cold-beer", requireStaff("platform_admin"), async (req: TenantRequest, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = coldBeerInput.safeParse(req.body);
  if (!id.success || !parsed.success) { res.status(400).json({ message: "Provide enabled, and optionally capabilities, website and adminSections." }); return; }
  const v = parsed.data;
  const capabilities = Object.fromEntries(LIVE_CAPABILITIES.map(c => [c, v.enabled && v.capabilities[c as "directory" | "community"] === true]));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tenant = (await client.query("SELECT id, features FROM tenants WHERE id=$1 FOR UPDATE", [id.data])).rows[0];
    if (!tenant) { await client.query("ROLLBACK"); res.status(404).json({ message: "Client not found." }); return; }
    const features = { ...(tenant.features ?? {}), coldBeer: capabilities } as Record<string, unknown>;
    if (v.adminSections === null) delete features.adminSections;
    else if (v.adminSections) features.adminSections = v.adminSections;
    if (v.enabled) {
      await client.query(
        "INSERT INTO cbt_businesses(tenant_id,website,synthetic) VALUES($1,COALESCE($2,'https://wewantcoldbeer.com'),false) ON CONFLICT(tenant_id) DO UPDATE SET website=COALESCE($2,cbt_businesses.website),synthetic=false",
        [id.data, v.website ?? null],
      );
    }
    await client.query("UPDATE tenants SET features=$2, config_version=config_version+1, updated_at=now() WHERE id=$1", [id.data, JSON.stringify(features)]);
    await client.query(
      "INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,details) VALUES($1,$2,'tenant.cold_beer_updated','tenant',$1,$3)",
      [id.data, req.session.staffUserId!, JSON.stringify({ capabilities, adminSections: features.adminSections ?? null })],
    );
    await client.query("COMMIT");
    res.json({ tenantId: id.data, coldBeer: capabilities, adminSections: features.adminSections ?? null });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error, tenantId: id.data }, "Cold Beer enrolment failed");
    res.status(500).json({ message: "Unable to update this client." });
  } finally { client.release(); }
});
export default router;
