import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db, pool } from "@workspace/db";
import { tenants, adminAuditLogs } from "@workspace/db/schema";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { LIVE_CAPABILITIES } from "../cbt/core";
import { CLUB_PRESETS, enabledModules, parseModules } from "../server/tenant-module-config";
import { inviteStaffOwner } from "../server/staff-password-reset";

const router: IRouter = Router();
router.get("/platform/tenants", requireStaff("platform_admin"), async (_req, res) => {
  const result = await db.execute(sql`SELECT t.id, t.name, t.slug, t.status,
    (SELECT count(*)::int FROM members m WHERE m.tenant_id=t.id) AS members,
    (SELECT count(*)::int FROM staff_users s WHERE s.tenant_id=t.id AND s.active=true) AS staff,
    (SELECT count(*)::int FROM memberships m WHERE m.tenant_id=t.id AND m.status='active') AS memberships,
    COALESCE((t.features->'coldBeer'->>'directory')::boolean,false) AS cold_beer,
    t.operating_mode, t.features AS features
    FROM tenants t ORDER BY t.name`);
  res.json({ tenants: result.rows.map(({ features, ...row }: Record<string, unknown>) => {
    const sections = (features as Record<string, unknown> | null)?.adminSections;
    return { ...row, modules: enabledModules(features), admin_sections: Array.isArray(sections) ? sections : null };
  }) });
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
// Invite the business owner by email. They choose their own password from a one-time 7-day link.
const inviteInput = z.object({ name: z.string().trim().min(1).max(160), email: z.string().trim().toLowerCase().email().max(254) });
const INVITE_ERRORS: Record<string, [number, string]> = {
  email_in_use: [409, "That email already has a Tenvo account for another business. Use a different email."],
  inactive: [409, "That person's account is turned off. Turn it back on under Staff, then invite again."],
  delivery_unavailable: [503, "Email isn't set up on Tenvo, so the invite can't be sent."],
  delivery_failed: [502, "The invite email couldn't be sent. Try again in a minute."],
};
router.post("/platform/tenants/:id/invite-owner", requireStaff("platform_admin"), async (req: TenantRequest, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = inviteInput.safeParse(req.body);
  if (!id.success || !parsed.success) { res.status(400).json({ message: "Enter the owner's name and a valid email." }); return; }
  const tenant = (await pool.query("SELECT id, name FROM tenants WHERE id=$1", [id.data])).rows[0];
  if (!tenant) { res.status(404).json({ message: "Client not found." }); return; }
  const inviter = (await pool.query("SELECT name FROM staff_users WHERE id=$1", [req.session.staffUserId])).rows[0];
  const result = await inviteStaffOwner({ tenantId: id.data, businessName: tenant.name, inviterName: inviter?.name || "Tenvo", ...parsed.data });
  if (result.outcome !== "sent") { const [code, message] = INVITE_ERRORS[result.outcome]!; res.status(code).json({ error: result.outcome, message }); return; }
  await pool.query(
    "INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,details) VALUES($1,$2,'staff.owner_invited','staff_user',$3,$4)",
    [id.data, req.session.staffUserId!, result.staffId, JSON.stringify({ created: result.created })],
  );
  res.status(201).json({ staffId: result.staffId, created: result.created, email: parsed.data.email });
});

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
// Switches modules on or off for one business. Only the fields sent change; everything else is kept.
const toggle = z.object({ enabled: z.boolean() }).strict();
const benefitInput = z.object({
  key: z.string().regex(/^[a-z0-9_]{1,60}$/), title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(400).default(""), kind: z.enum(["monthly", "birthday"]),
  plans: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
}).strict();
const modulesInput = z.object({
  club: z.object({
    enabled: z.boolean().optional(),
    preset: z.enum(CLUB_PRESETS).nullable().optional(),
    sandboxCheckout: z.boolean().optional(),
    benefits: z.array(benefitInput).max(20).optional(),
  }).strict().optional(),
  points: toggle.optional(), square: toggle.optional(), shift4: toggle.optional(), shopify: toggle.optional(),
}).strict();
router.put("/platform/tenants/:id/modules", requireStaff("platform_admin"), async (req: TenantRequest, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = modulesInput.safeParse(req.body);
  if (!id.success || !parsed.success) { res.status(400).json({ message: "Send the modules to change, for example { \"points\": { \"enabled\": true } }." }); return; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tenant = (await client.query("SELECT id, features FROM tenants WHERE id=$1 FOR UPDATE", [id.data])).rows[0];
    if (!tenant) { await client.query("ROLLBACK"); res.status(404).json({ message: "Client not found." }); return; }
    const current = parseModules((tenant.features ?? {}).modules);
    const v = parsed.data;
    const modules = {
      club: { ...current.club, ...(v.club ?? {}) },
      points: v.points ?? current.points,
      square: v.square ?? current.square,
      shift4: v.shift4 ?? current.shift4,
      shopify: v.shopify ?? current.shopify,
    };
    const saved = parseModules(modules);
    const features = { ...(tenant.features ?? {}), modules: saved };
    await client.query("UPDATE tenants SET features=$2, config_version=config_version+1, updated_at=now() WHERE id=$1", [id.data, JSON.stringify(features)]);
    await client.query(
      "INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,details) VALUES($1,$2,'tenant.modules_updated','tenant',$1,$3)",
      [id.data, req.session.staffUserId!, JSON.stringify({ changed: v, modules: enabledModules(features) })],
    );
    await client.query("COMMIT");
    res.json({ tenantId: id.data, modules: saved });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error, tenantId: id.data }, "Module update failed");
    res.status(500).json({ message: "Unable to update this client's modules." });
  } finally { client.release(); }
});
// Program and app settings that Tenvo sets for a business: operating mode, member-app words, tabs, ordering
// mode and plain feature flags. Owners see the result but change only their business details.
const PLATFORM_MANAGED_FEATURES = ["coldBeer", "adminSections", "modules"];
const plainFlags = (features: unknown) => Object.fromEntries(
  Object.entries((features ?? {}) as Record<string, unknown>).filter(([k, v]) => !PLATFORM_MANAGED_FEATURES.includes(k) && (v === null || typeof v !== "object")),
);
const flagValue = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);
const clientSettingsInput = z.object({
  operatingMode: z.enum(["loyalty", "club"]).optional(),
  vocabulary: z.record(z.string().trim().min(1).max(60), z.string().max(200)).optional(),
  flags: z.record(z.string().trim().min(1).max(60), flagValue).optional(),
  tabs: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
  orderingMode: z.string().trim().min(1).max(80).optional(),
}).strict();
const clientSettingsOf = (t: Record<string, any>) => ({
  operatingMode: t.operating_mode, vocabulary: t.vocabulary ?? {}, flags: plainFlags(t.features), tabs: t.tabs ?? [], orderingMode: t.pos_provider,
});
router.get("/platform/tenants/:id/settings", requireStaff("platform_admin"), async (req: TenantRequest, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ message: "Unknown client." }); return; }
  const tenant = (await pool.query("SELECT operating_mode, vocabulary, features, tabs, pos_provider FROM tenants WHERE id=$1", [id.data])).rows[0];
  if (!tenant) { res.status(404).json({ message: "Client not found." }); return; }
  res.json({ settings: clientSettingsOf(tenant) });
});
router.put("/platform/tenants/:id/settings", requireStaff("platform_admin"), async (req: TenantRequest, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = clientSettingsInput.safeParse(req.body);
  if (!id.success || !parsed.success) { res.status(400).json({ message: "Check the program settings: names up to 60 characters, values up to 200, and at most 12 tabs." }); return; }
  const v = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tenant = (await client.query("SELECT features FROM tenants WHERE id=$1 FOR UPDATE", [id.data])).rows[0];
    if (!tenant) { await client.query("ROLLBACK"); res.status(404).json({ message: "Client not found." }); return; }
    // Flags replace the plain flags only. Modules, Cold Beer and menu settings are kept as they are.
    const saved = (tenant.features ?? {}) as Record<string, unknown>;
    const structured = Object.fromEntries(Object.entries(saved).filter(([k, val]) => PLATFORM_MANAGED_FEATURES.includes(k) || (val !== null && typeof val === "object")));
    const features = v.flags ? { ...v.flags, ...structured } : saved;
    const updated = (await client.query(
      `UPDATE tenants SET operating_mode=COALESCE($2,operating_mode), vocabulary=COALESCE($3,vocabulary), features=$4,
         tabs=COALESCE($5,tabs), pos_provider=COALESCE($6,pos_provider), config_version=config_version+1, updated_at=now()
       WHERE id=$1 RETURNING operating_mode, vocabulary, features, tabs, pos_provider`,
      [id.data, v.operatingMode ?? null, v.vocabulary ? JSON.stringify(v.vocabulary) : null, JSON.stringify(features), v.tabs ? JSON.stringify(v.tabs) : null, v.orderingMode ?? null],
    )).rows[0];
    await client.query(
      "INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,details) VALUES($1,$2,'tenant.settings_updated','tenant',$1,$3)",
      [id.data, req.session.staffUserId!, JSON.stringify({ changed: Object.keys(v) })],
    );
    await client.query("COMMIT");
    res.json({ settings: clientSettingsOf(updated) });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error, tenantId: id.data }, "Client settings update failed");
    res.status(500).json({ message: "Unable to save this client's settings." });
  } finally { client.release(); }
});
export default router;
