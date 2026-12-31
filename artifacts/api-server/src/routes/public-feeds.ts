// Signed-out, read-only feeds a business's app can load without a member session:
//   GET /api/public/:slug/bars    Cold Beer directory with each bar's latest reading
//   GET /api/public/:slug/events  published events
//   GET /api/public/:slug/posts   published owner updates
//   GET /api/public/:slug/socials what the owner chose to show from Instagram, plus profile links
//   GET /api/public/:slug/shop    the connected Shopify store's products, variants and cart link
// Mounted before the credentialed CORS policy: these carry no cookies and no personal data, so any
// origin may read them. Responses are cacheable and answer If-None-Match with 304.
import { createHash } from "node:crypto";
import { Router, type IRouter, type Response } from "express";
import { pool } from "@workspace/db";
import { resolvePublicTenantBySlug } from "../server/tenant-resolution";
import type { TenantRequest } from "../server/request-context";
import { capabilities } from "../cbt/core";
import { getTenantSocialSettings } from "../server/social-settings";
import { publicSocialPosts } from "../server/instagram-connection";
import { shopifyCatalog, ShopifyError } from "../server/shopify-connection";

const router: IRouter = Router();
const MAX_ROWS = 2000;
const CACHE_SECONDS = 60;

router.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Expose-Headers", "ETag");
  res.setHeader("Vary", "Accept-Encoding");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET");
    res.setHeader("Access-Control-Allow-Headers", "If-None-Match");
    res.setHeader("Access-Control-Max-Age", "600");
    res.status(204).end();
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.status(405).json({ message: "Read-only feed." });
    return;
  }
  next();
});

function send(req: TenantRequest, res: Response, payload: object): void {
  const body = JSON.stringify(payload);
  const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
  res.setHeader("Cache-Control", `public, max-age=${CACHE_SECONDS}`);
  res.setHeader("ETag", etag);
  if (req.get("If-None-Match") === etag) {
    res.status(304).end();
    return;
  }
  res.type("application/json").send(body);
}
function failed(req: TenantRequest, res: Response, error: unknown, feed: string): void {
  req.log.error({ err: error, feed, tenantId: req.tenant?.id }, "Public feed failed");
  res.status(500).json({ message: "Unable to load this feed." });
}

router.get("/:slug/bars", resolvePublicTenantBySlug, async (req: TenantRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    // Same answer whether the business does not exist here or has no directory: nothing to list.
    if (!(await capabilities(tenantId).catch(() => new Set<string>())).has("directory")) {
      res.status(404).json({ message: "This business has no public directory." });
      return;
    }
    const rows = (await pool.query(
      `SELECT b.id, b.name, b.city, b.address, b.lat, b.lng, b.verification, b.created_at AS "addedAt",
        r.temperature, r.unit, r.measured_at AS "measuredAt",
        EXISTS(SELECT 1 FROM cbt_partners p WHERE p.tenant_id=b.tenant_id AND p.bar_id=b.id AND p.enrolled) AS partner,
        v.url AS "videoUrl", v.poster_url AS "videoPosterUrl"
       FROM cbt_bars b
       LEFT JOIN cbt_bar_videos v ON v.tenant_id=b.tenant_id AND v.bar_id=b.id
       LEFT JOIN LATERAL (
         SELECT temperature, unit, measured_at FROM cbt_readings
         WHERE tenant_id=b.tenant_id AND bar_id=b.id ORDER BY measured_at DESC NULLS LAST, id DESC LIMIT 1
       ) r ON true
       WHERE b.tenant_id=$1 ORDER BY b.name, b.id LIMIT $2`,
      [tenantId, MAX_ROWS],
    )).rows;
    send(req, res, {
      bars: rows.map((b) => ({
        id: b.id, name: b.name, city: b.city, address: b.address,
        lat: b.lat, lng: b.lng, verified: b.verification === "verified", partner: b.partner, addedAt: b.addedAt ?? null,
        reading: b.temperature === null ? null : { temperature: Number(b.temperature), unit: b.unit, measuredAt: b.measuredAt },
        video: b.videoUrl ? { url: b.videoUrl, posterUrl: b.videoPosterUrl ?? null } : null,
      })),
    });
  } catch (error) { failed(req, res, error, "bars"); }
});

router.get("/:slug/events", resolvePublicTenantBySlug, async (req: TenantRequest, res) => {
  try {
    // Drafts and canceled events never leave the dashboard. An event with no details row predates
    // statuses and is treated as published, matching the dashboard's own listing.
    const rows = (await pool.query(
      `SELECT e.id, e.title, e.description, e.start_at AS "startAt", e.end_at AS "endAt",
        e.hero_image_url AS "imageUrl", e.featured, COALESCE(d.timezone,'UTC') AS timezone,
        l.name AS "locationName", l.address AS "locationAddress"
       FROM events e
       LEFT JOIN event_details d ON d.event_id=e.id AND d.tenant_id=e.tenant_id
       LEFT JOIN locations l ON l.id=e.location_id AND l.tenant_id=e.tenant_id
       WHERE e.tenant_id=$1 AND COALESCE(d.status,'published')='published'
       ORDER BY e.start_at DESC LIMIT $2`,
      [req.tenant!.id, MAX_ROWS],
    )).rows;
    send(req, res, { events: rows });
  } catch (error) { failed(req, res, error, "events"); }
});

router.get("/:slug/posts", resolvePublicTenantBySlug, async (req: TenantRequest, res) => {
  try {
    const rows = (await pool.query(
      `SELECT id, title, body, image_url AS "imageUrl", link_url AS "linkUrl", published_at AS "publishedAt"
       FROM tenant_posts WHERE tenant_id=$1 AND status='published' AND published_at<=now()
       ORDER BY published_at DESC, id LIMIT 200`,
      [req.tenant!.id],
    )).rows;
    send(req, res, { posts: rows });
  } catch (error) { failed(req, res, error, "posts"); }
});

// Same public shape the member app gets in its tenant config: nothing about the connected account itself.
// When the owner turns Socials off, the feed says so and returns no posts.
router.get("/:slug/socials", resolvePublicTenantBySlug, async (req: TenantRequest, res) => {
  try {
    const settings = await getTenantSocialSettings(req.tenant!.id);
    const posts = settings.showOnHome ? await publicSocialPosts(req.tenant!.id, settings) : [];
    send(req, res, {
      show: settings.showOnHome,
      showFollowButton: settings.showFollowButton,
      profiles: settings.profiles,
      posts: posts.map(({ id, imageUrl, postUrl, caption, altText }) => ({ id, imageUrl, postUrl, caption, altText })),
    });
  } catch (error) { failed(req, res, error, "socials"); }
});

// Checkout never happens here: the app builds a Shopify cart link from the variant ids and the store's cartUrl.
router.get("/:slug/shop", resolvePublicTenantBySlug, async (req: TenantRequest, res) => {
  try {
    send(req, res, await shopifyCatalog(req.tenant!.id));
  } catch (error) {
    // Same answer whether Shopify isn't set up, the store isn't connected or the access was revoked: no shop to show.
    if (error instanceof ShopifyError && ["configuration", "not_connected"].includes(error.reason)) {
      res.status(404).json({ message: "This business has no connected shop." });
      return;
    }
    failed(req, res, error, "shop");
  }
});

export default router;
