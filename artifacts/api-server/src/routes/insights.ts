/* Insights routes.
   - POST /api/app-events/:slug  Member apps send usage events in batches. Signed-out is fine; a
     member token, when sent, ties events to that member only if it belongs to the same business.
   - GET /api/platform/insights[/:tenantId]  Platform admin only for now. Later this can open to
     owners per business as a paid module. */
import { Router, type IRouter } from "express";
import { requireStaff } from "../middlewares/auth";
import { findMemberSession } from "../server/member-auth";
import { resolvePublicTenantBySlug } from "../server/tenant-resolution";
import type { TenantRequest } from "../server/request-context";
import { apiHealth, parseBatch, platformInsights, storeBatch, tenantInsights } from "../server/insights";
import { sentryEnabled } from "../server/sentry";

const router: IRouter = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// 120 batches a minute per device and business is far above what an app sends (one every ~15 s).
const windows = new Map<string, { start: number; n: number }>();
function limited(key: string) {
  const now = Date.now();
  const w = windows.get(key);
  if (!w || now - w.start > 60_000) {
    windows.set(key, { start: now, n: 1 });
    if (windows.size > 50_000) for (const [k, v] of windows) if (now - v.start > 60_000) windows.delete(k);
    return false;
  }
  return ++w.n > 120;
}

router.post("/app-events/:slug", resolvePublicTenantBySlug, async (req: TenantRequest, res) => {
  const tenantId = req.tenant!.id;
  const batch = parseBatch(req.body);
  if (!batch) {
    res.status(400).json({ error: "INVALID_EVENTS", message: "Send deviceId, sessionId and 1 to 50 events." });
    return;
  }
  if (limited(`${tenantId}:${batch.deviceId}`) || limited(`${tenantId}:${req.ip}`)) {
    res.status(429).json({ error: "RATE_LIMITED", message: "Too many event batches. Try again in a minute." });
    return;
  }
  try {
    let memberId: string | null = null;
    const token = /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(req.get("Authorization") ?? "")?.[1];
    if (token) {
      const session = await findMemberSession(token);
      if (session && session.tenantId === tenantId) memberId = session.memberId;
    }
    await storeBatch(tenantId, memberId, batch);
    res.status(202).json({ accepted: batch.events.length });
  } catch (error) {
    req.log.error({ err: error }, "App event intake failed");
    res.status(500).json({ error: "EVENTS_NOT_SAVED", message: "Events could not be saved." });
  }
});

const daysOf = (v: unknown) => (["7", "30", "90"].includes(String(v)) ? Number(v) : 30);

router.get("/platform/insights", requireStaff("platform_admin"), async (req, res, next) => {
  try {
    const days = daysOf(req.query.days);
    const [businesses, health] = await Promise.all([platformInsights(days), apiHealth(days)]);
    res.json({ days, businesses, health, sentry: sentryEnabled() });
  } catch (error) { next(error); }
});

router.get("/platform/insights/:tenantId", requireStaff("platform_admin"), async (req, res, next) => {
  const tenantId = String(req.params.tenantId);
  if (!UUID.test(tenantId)) { res.status(400).json({ error: "INVALID_TENANT", message: "Unknown business." }); return; }
  try {
    res.json(await tenantInsights(tenantId, daysOf(req.query.days)));
  } catch (error) { next(error); }
});

export default router;
