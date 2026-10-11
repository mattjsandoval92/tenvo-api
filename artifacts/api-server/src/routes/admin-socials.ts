import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { tenantSocialSettings, tenantInstagramConnections, tenants, type TenantSocialSettings } from "@workspace/db/schema";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { ensureSocialSettings, getTenantSocialSettings } from "../server/social-settings";
import { beginInstagramAuthorization, completeInstagramAuthorization, consumeInstagramState, disconnectInstagram, instagramAdminState, synchronizeInstagram } from "../server/instagram-connection";
import { instagramConfig, InstagramError } from "../server/instagram-provider";

const router: IRouter = Router();
router.use("/admin/socials", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
const publicHttps = (value: string) => {
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; } catch { return false; }
};
const profileSchema = z.object({
  platform: z.enum(["instagram", "facebook", "tiktok", "youtube", "x"]),
  url: z.string().url().max(500).refine(publicHttps, "Use a public HTTPS profile URL without credentials."),
});
const postSchema = z.object({
  id: z.string().min(1).max(80),
  imageUrl: z.string().url().max(2000).refine(publicHttps, "Use an HTTPS image URL without credentials."),
  postUrl: z.string().url().max(2000).refine(publicHttps, "Use an HTTPS post URL without credentials."),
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
  instagramFeedMode: z.enum(["selected", "latest"]).optional(),
  instagramHiddenPostIds: z.array(z.string().regex(/^ig_\d+$/)).max(100).optional(),
});

router.get("/admin/socials", requireStaff("owner"), async (req: TenantRequest, res) => {
  const settings = await getTenantSocialSettings(req.tenantId!);
  res.json({ settings, ...await instagramAdminState(req.tenantId!) });
});

router.put("/admin/socials", requireStaff("owner"), async (req: TenantRequest, res: Response) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "INVALID_REQUEST", message: "Check the social settings and try again." });
    return;
  }
  await ensureSocialSettings();
  const saved = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(tenantSocialSettings).where(eq(tenantSocialSettings.tenantId, req.tenantId!)).for("update");
    const [connection] = await tx.select().from(tenantInstagramConnections).where(eq(tenantInstagramConnections.tenantId, req.tenantId!));
    const knownPosts = new Set([...(existing?.settings.posts ?? []), ...(connection?.media ?? [])].map((post) => post.id));
    if (parsed.data.posts.some((post) => /^ig_\d+$/.test(post.id) && !knownPosts.has(post.id))) return undefined;
    // Provenance is server-owned. Ignore browser-supplied account identifiers.
    const sources = new Map([...(existing?.settings.posts ?? []), ...(connection?.media ?? [])]
      .filter((post) => post.instagramSource).map((post) => [post.id, post.instagramSource!]));
    const settings: TenantSocialSettings = { ...parsed.data, posts: parsed.data.posts.map((post) => ({
      ...post, ...(sources.has(post.id) ? { instagramSource: sources.get(post.id) } : {}),
    })) };
    const profileSource = existing?.settings.instagramProfileSource;
    if (profileSource && settings.profiles.some((profile) => profile.platform === "instagram" && profile.url === profileSource.url)) {
      settings.instagramProfileSource = profileSource;
    }
    const hiddenSources = { ...(existing?.settings.instagramHiddenSources ?? {}), ...Object.fromEntries(sources) };
    const retainedHiddenSources = Object.fromEntries((settings.instagramHiddenPostIds ?? [])
      .filter((id) => hiddenSources[id]).map((id) => [id, hiddenSources[id]!]));
    if (Object.keys(retainedHiddenSources).length) settings.instagramHiddenSources = retainedHiddenSources;
    if (settings.instagramHiddenPostIds) {
      settings.instagramHiddenPostIds = settings.instagramHiddenPostIds.filter((id) =>
        hiddenSources[id] || (existing?.settings.instagramHiddenPostIds ?? []).includes(id));
    }
    const [row] = await tx.insert(tenantSocialSettings).values({
      tenantId: req.tenantId!, settings, updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: tenantSocialSettings.tenantId,
      set: { settings, updatedAt: new Date() },
    }).returning();
    await tx.update(tenants).set({
      configVersion: sql`${tenants.configVersion} + 1`, updatedAt: new Date(),
    }).where(eq(tenants.id, req.tenantId!));
    return row!;
  });
  if (!saved) {
    res.status(409).json({ error: "INSTAGRAM_CONTENT_CHANGED", message: "Instagram content changed or was deleted. Reload Socials before saving imported posts." });
    return;
  }
  req.log.info({ tenantId: req.tenantId!, operation: "social_settings_saved" }, "Tenant social settings saved");
  res.json({ settings: saved.settings, ...await instagramAdminState(req.tenantId!) });
});

function safeOAuthError(req: TenantRequest, res: Response, error: unknown) {
  const reason = error instanceof InstagramError ? error.reason : "storage";
  req.log.warn({ operation: "instagram_connection", tenantId: req.tenantId, reason }, "Instagram operation did not complete");
  const message = reason === "configuration" ? "Instagram Login is not configured. Manual curated posts still work." :
    reason === "authorization" ? "Instagram authorization expired or was revoked. Reconnect your account." :
    reason === "conflict" ? "The connection changed while this request was running. Reload and try again." :
    "Instagram could not complete this request. Try again later.";
  res.status(reason === "configuration" ? 503 : reason === "authorization" ? 409 : 502).json({ error: "INSTAGRAM_UNAVAILABLE", message });
}

function validInstagramOrigin(req: TenantRequest): boolean {
  const config = instagramConfig();
  if (!config) throw new InstagramError("configuration");
  return req.get("Origin") === new URL(config.redirectUri).origin;
}

router.post("/admin/socials/instagram/connect", requireStaff("owner"), async (req: TenantRequest, res) => {
  try {
    if (!validInstagramOrigin(req)) { res.status(403).json({ error: "ORIGIN_REJECTED", message: "Open the configured owner dashboard before connecting Instagram." }); return; }
    const authorizationUrl = await beginInstagramAuthorization(req.tenantId!, req.session.staffUserId!, req.sessionID);
    res.json({ authorizationUrl });
  } catch (error) { safeOAuthError(req, res, error); }
});

router.get("/admin/socials/instagram/callback", requireStaff("owner"), async (req: TenantRequest, res) => {
  const config = instagramConfig();
  if (!config) { safeOAuthError(req, res, new InstagramError("configuration")); return; }
  const redirect = (outcome: string) => {
    const target = new URL(config.dashboardUrl);
    target.searchParams.set("panel", "socials");
    target.searchParams.set("instagram", outcome);
    res.redirect(303, target.toString());
  };
  try {
    if (typeof req.query.state !== "string") throw new InstagramError("invalid_state");
    const { generation, startedAt } = await consumeInstagramState(req.query.state, req.tenantId!, req.session.staffUserId!, req.sessionID);
    if (req.query.error) { redirect(req.query.error === "access_denied" ? "denied" : "failed"); return; }
    if (typeof req.query.code !== "string" || !req.query.code || req.query.code.length > 4096) { redirect("failed"); return; }
    await completeInstagramAuthorization(req.tenantId!, req.session.staffUserId!, generation, req.query.code, startedAt);
    req.log.info({ operation: "instagram_connected", tenantId: req.tenantId }, "Instagram connected");
    redirect("connected");
  } catch (error) {
    const reason = error instanceof InstagramError ? error.reason : "storage";
    req.log.warn({ operation: "instagram_callback", tenantId: req.tenantId, reason }, "Instagram callback rejected or failed");
    if (reason === "invalid_state" || reason === "expired_state") {
      // Never redirect on a mismatched state: the callback has not been authenticated as this flow.
      res.status(400).json({ error: "INSTAGRAM_STATE_INVALID", message: "Authorization is expired, already used, or does not belong to this owner session. Return to Socials and reconnect." });
      return;
    }
    redirect("failed");
  }
});

router.post("/admin/socials/instagram/refresh", requireStaff("owner"), async (req: TenantRequest, res) => {
  try {
    if (!validInstagramOrigin(req)) { res.status(403).json({ error: "ORIGIN_REJECTED", message: "Use the configured owner dashboard." }); return; }
    await synchronizeInstagram(req.tenantId!);
    res.json({ settings: await getTenantSocialSettings(req.tenantId!), ...await instagramAdminState(req.tenantId!) });
  } catch (error) { safeOAuthError(req, res, error); }
});

router.post("/admin/socials/instagram/disconnect", requireStaff("owner"), async (req: TenantRequest, res) => {
  try {
    const configuredOrigin = process.env.TENVO_INSTAGRAM_DASHBOARD_URL;
    if (!configuredOrigin || req.get("Origin") !== new URL(configuredOrigin).origin) {
      res.status(403).json({ error: "ORIGIN_REJECTED", message: "Use the configured owner dashboard." }); return;
    }
    await disconnectInstagram(req.tenantId!);
    req.log.info({ operation: "instagram_disconnected", tenantId: req.tenantId }, "Instagram disconnected locally");
    res.json({ settings: await getTenantSocialSettings(req.tenantId!), ...await instagramAdminState(req.tenantId!) });
  } catch (error) { safeOAuthError(req, res, error); }
});

export default router;
