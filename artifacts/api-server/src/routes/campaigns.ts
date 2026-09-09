import { Router, type IRouter } from "express";
import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@workspace/db";
import { campaigns, memberDevices } from "@workspace/db/schema";
import { requireMember, requireStaff, type AuthenticatedMemberRequest } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { runCampaignTriggers } from "../server/services/campaigns";

const router: IRouter = Router();
const triggerTypes = ["signup","visit_count","birthday","days_inactive","period_start","location_visit","manual"] as const;
const campaignSchema = z.object({
  name: z.string().trim().min(1).max(120), triggerType: z.enum(triggerTypes),
  triggerConfig: z.record(z.unknown()).default({}), title: z.string().trim().min(1).max(180),
  body: z.string().trim().min(1).max(1000), deepLink: z.string().trim().min(1).max(500),
  grantBenefit: z.record(z.unknown()).nullable().default(null), cooldownDays: z.number().int().min(0).max(365).default(0),
  quietHours: z.record(z.unknown()).default({ start: 21, end: 9 }),
  channels: z.array(z.enum(["push"])).min(1).default(["push"]), active: z.boolean().default(false),
});
const deviceSchema = z.object({ expoPushToken: z.string().regex(/^ExponentPushToken\[[^\]]+\]$|^ExpoPushToken\[[^\]]+\]$/), platform: z.enum(["ios","android"]) });
const idParam = (value: string | string[] | undefined) => typeof value === "string" ? value : "";

router.post("/me/devices", requireMember, async (req: AuthenticatedMemberRequest, res) => {
  const parsed = deviceSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "INVALID_DEVICE", message: "A valid Expo push token and platform are required." }); return; }
  const [device] = await db.insert(memberDevices).values({ tenantId: req.tenantId!, memberId: req.memberId!, ...parsed.data })
    .onConflictDoUpdate({ target: memberDevices.expoPushToken, set: { tenantId: req.tenantId!, memberId: req.memberId!, platform: parsed.data.platform, lastSeenAt: new Date(), disabledAt: null } }).returning();
  res.status(201).json({ device });
});
router.get("/admin/campaigns", requireStaff("manager"), async (req: TenantRequest, res) => {
  const result = await db.execute(sql`SELECT c.*, count(cs.id)::int sends, count(cs.opened_at)::int opens, count(cs.resulting_redemption_id)::int attributed_redemptions FROM campaigns c LEFT JOIN campaign_sends cs ON cs.campaign_id=c.id AND cs.tenant_id=c.tenant_id WHERE c.tenant_id=${req.tenantId!} GROUP BY c.id ORDER BY c.name`);
  res.json({ campaigns: result.rows });
});
router.post("/admin/campaigns", requireStaff("manager"), async (req: TenantRequest, res) => {
  const parsed = campaignSchema.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: "INVALID_CAMPAIGN", details: parsed.error.flatten() }); return; }
  const [campaign] = await db.insert(campaigns).values({ tenantId: req.tenantId!, ...parsed.data }).returning(); res.status(201).json({ campaign });
});
router.patch("/admin/campaigns/:id", requireStaff("manager"), async (req: TenantRequest, res) => {
  const parsed = campaignSchema.partial().safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: "INVALID_CAMPAIGN", details: parsed.error.flatten() }); return; }
  const [campaign] = await db.update(campaigns).set(parsed.data).where(and(eq(campaigns.id, idParam(req.params.id)), eq(campaigns.tenantId, req.tenantId!))).returning();
  if (!campaign) { res.status(404).json({ error: "CAMPAIGN_NOT_FOUND" }); return; } res.json({ campaign });
});
router.get("/admin/campaigns/:id/preview", requireStaff("manager"), async (req: TenantRequest, res) => {
  const [campaign] = await db.select().from(campaigns).where(and(eq(campaigns.id, idParam(req.params.id)), eq(campaigns.tenantId, req.tenantId!))).limit(1);
  if (!campaign) { res.status(404).json({ error: "CAMPAIGN_NOT_FOUND" }); return; }
  res.json({ preview: { title: campaign.title, body: campaign.body, deepLink: campaign.deepLink, channels: campaign.channels } });
});
router.post("/internal/run-triggers", async (req, res) => {
  const configured = process.env.INTERNAL_TRIGGER_SECRET;
  const supplied = req.header("INTERNAL_TRIGGER_SECRET");
  if (!configured || !supplied || supplied.length !== configured.length || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(configured))) {
    res.status(401).json({ error: "UNAUTHORIZED" }); return;
  }
  res.json({ status: "ok", ...(await runCampaignTriggers()) });
});
export default router;