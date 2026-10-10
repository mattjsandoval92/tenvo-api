import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { tenantSocialSettings, tenants } from "@workspace/db/schema";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { ensureSocialSettings, getTenantSocialSettings, instagramAuthorization } from "../server/social-settings";

const router: IRouter = Router();
const profileSchema = z.object({
  platform: z.enum(["instagram", "facebook", "tiktok", "youtube", "x"]),
  url: z.string().url().max(500).refine((value) => value.startsWith("https://"), "Use an HTTPS profile URL."),
});
const postSchema = z.object({
  id: z.string().min(1).max(80),
  imageUrl: z.string().url().max(2000).refine((value) => value.startsWith("https://"), "Use an HTTPS image URL."),
  postUrl: z.string().url().max(2000).refine((value) => value.startsWith("https://"), "Use an HTTPS post URL."),
  caption: z.string().max(500),
  altText: z.string().trim().min(1).max(300),
  visible: z.boolean(),
});
const settingsSchema = z.object({
  showOnHome: z.boolean(),
  showFollowButton: z.boolean(),
  profiles: z.array(profileSchema).max(5).refine(
    (items) => new Set(items.map((item) => item.platform)).size === items.length,
    "Each social platform can only be added once.",
  ),
  posts: z.array(postSchema).max(30).refine(
    (items) => new Set(items.map((item) => item.id)).size === items.length,
    "Post identifiers must be unique.",
  ),
});

router.get("/admin/socials", requireStaff("owner"), async (req: TenantRequest, res) => {
  const settings = await getTenantSocialSettings(req.tenantId!);
  res.json({ settings, instagramAuthorization });
});

router.put("/admin/socials", requireStaff("owner"), async (req: TenantRequest, res: Response) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "Check the social settings and try again." });
    return;
  }
  await ensureSocialSettings();
  const [saved] = await db.insert(tenantSocialSettings).values({
    tenantId: req.tenantId!,
    settings: parsed.data,
    updatedAt: new Date(),
  }).onConflictDoUpdate({
    target: tenantSocialSettings.tenantId,
    set: { settings: parsed.data, updatedAt: new Date() },
  }).returning();
  await db.update(tenants).set({
    configVersion: sql`${tenants.configVersion} + 1`,
    updatedAt: new Date(),
  }).where(eq(tenants.id, req.tenantId!));
  req.log.info({ tenantId: req.tenantId!, operation: "social_settings_saved" }, "Tenant social settings saved");
  res.json({ settings: saved.settings, instagramAuthorization });
});

export default router;
