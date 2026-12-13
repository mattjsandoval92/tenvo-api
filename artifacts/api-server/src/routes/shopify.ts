// Owner store connection: /api/admin/shopify/* (status, connect, callback, KPIs, disconnect) and the
// raw-body webhook handler mounted in app.ts at /api/shopify/webhooks.
import { Router, type IRouter, type Request, type Response } from "express";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { absoluteUrl } from "../config/base-urls";
import { beginShopifyAuthorization, completeShopifyAuthorization, disconnectShopify, handleShopifyWebhook, shopifyKpis, shopifyStatus, ShopifyError } from "../server/shopify-connection";

const router: IRouter = Router();
router.use("/admin/shopify", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer"); next(); });

const MESSAGES: Record<ShopifyError["reason"], [number, string]> = {
  configuration: [503, "Shopify isn't set up on Tenvo yet."],
  invalid_shop: [400, "Enter your store's web address, like yourstore.com or your-store.myshopify.com."],
  shop_not_found: [400, "We couldn't find a Shopify store at that address. Try the address you type to visit your store, like yourstore.com."],
  invalid_state: [400, "That connection attempt couldn't be verified. Start again from Tenvo."],
  expired_state: [400, "That connection attempt expired. Start again from Tenvo."],
  invalid_hmac: [401, "Shopify's signature didn't match. Start again from Tenvo."],
  provider: [502, "Shopify didn't answer as expected. Try again in a minute."],
  not_connected: [409, "Your store isn't connected. Connect it again."],
  scope: [400, "Shopify didn't grant the access Tenvo needs (orders and products). Connect again and approve both."],
};
const fail = (res: Response, e: unknown) => {
  if (e instanceof ShopifyError) { const [code, message] = MESSAGES[e.reason]; res.status(code).json({ error: e.reason, message }); return; }
  throw e;
};

router.get("/admin/shopify", requireStaff("owner"), async (req: TenantRequest, res) => { res.json(await shopifyStatus(req.tenantId!)); });

router.post("/admin/shopify/connect", requireStaff("owner"), async (req: TenantRequest, res) => {
  try { res.json({ authorizationUrl: await beginShopifyAuthorization(req.tenantId!, req.session.staffUserId!, req.sessionID, req.body?.shop) }); }
  catch (e) { fail(res, e); }
});

// Shopify sends the owner back here. Always land on the dashboard's Shop page with the outcome.
router.get("/admin/shopify/callback", requireStaff("owner"), async (req: TenantRequest, res) => {
  const back = (outcome: string) => res.redirect(303, `${absoluteUrl("admin", "/admin/")}?panel=shop&shopify=${outcome}`);
  try { await completeShopifyAuthorization(req.tenantId!, req.session.staffUserId!, req.sessionID, req.query as Record<string, unknown>); back("connected"); }
  catch (e) {
    if (e instanceof ShopifyError) { req.log.warn({ event: "shopify_connect_failed", reason: e.reason }, "Shopify connection failed"); back(e.reason); return; }
    req.log.error({ event: "shopify_connect_failed" }, "Shopify connection failed"); back("provider");
  }
});

router.get("/admin/shopify/kpis", requireStaff("owner"), async (req: TenantRequest, res) => {
  const days = [7, 30, 60].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  try { res.json(await shopifyKpis(req.tenantId!, days, req.query.refresh === "1")); } catch (e) { fail(res, e); }
});

router.post("/admin/shopify/disconnect", requireStaff("owner"), async (req: TenantRequest, res) => {
  await disconnectShopify(req.tenantId!); res.json(await shopifyStatus(req.tenantId!));
});

export async function shopifyWebhookHandler(req: Request, res: Response) {
  try {
    if (!Buffer.isBuffer(req.body)) { res.status(400).json({ message: "Raw signed request required" }); return; }
    res.json(await handleShopifyWebhook(req.get("x-shopify-topic") ?? "", req.get("x-shopify-shop-domain") ?? "", req.body, req.get("x-shopify-hmac-sha256") ?? ""));
  } catch (e) {
    if (e instanceof ShopifyError) { res.status(e.reason === "invalid_hmac" ? 401 : 400).json({ message: "Invalid webhook" }); return; }
    res.status(500).json({ message: "Webhook failed" });
  }
}
export default router;
