// Owner POS page: which point of sale the business uses (set by Tenvo on the client page), whether it can
// connect, the Clover connection, and purchases received in the last 30 days.
import { Router } from "express";
import { pool } from "@workspace/db";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { absoluteUrl } from "../config/base-urls";
import { isPosProvider, posPurchaseSummary } from "../server/pos/purchases";
import { CloverError, beginCloverAuthorization, cloverStatus, completeCloverAuthorization, disconnectClover } from "../server/pos/clover";

const router = Router();
router.use("/admin/pos", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer"); next(); });

/** How each POS reaches Tenvo today. */
export const POS_CONNECTION: Record<string, "connect" | "settings" | "partner" | "none"> = {
  clover: "connect", square: "settings", shift4: "settings", toast: "partner", arryved: "partner", lightspeed: "partner", spoton: "partner", other: "none", manual: "none",
};

router.get("/admin/pos", requireStaff("manager"), async (req: TenantRequest, res) => {
  const t = (await pool.query("SELECT pos_provider FROM tenants WHERE id=$1", [req.tenantId])).rows[0];
  const provider = isPosProvider(t?.pos_provider) ? t.pos_provider : "manual";
  res.json({
    provider,
    connection: POS_CONNECTION[provider],
    clover: await cloverStatus(req.tenantId!),
    purchases: await posPurchaseSummary(req.tenantId!),
  });
});

const fail = (res: any, e: unknown) => {
  if (e instanceof CloverError) { res.status(e.reason === "not_configured" ? 503 : 400).json({ error: e.reason, message: e.reason === "not_configured" ? "Clover isn't set up on Tenvo yet." : "Couldn't start the Clover connection." }); return; }
  res.status(500).json({ error: "error", message: "Couldn't start the Clover connection." });
};

router.post("/admin/pos/clover/connect", requireStaff("owner"), async (req: TenantRequest, res) => {
  try { res.json({ authorizationUrl: await beginCloverAuthorization(req.tenantId!, req.session.staffUserId!, req.sessionID) }); }
  catch (e) { fail(res, e); }
});

// Clover sends the owner back here. Always land on the dashboard's POS page with the outcome.
router.get("/admin/pos/clover/callback", requireStaff("owner"), async (req: TenantRequest, res) => {
  const back = (outcome: string) => res.redirect(303, `${absoluteUrl("admin", "/admin/")}?panel=pos&clover=${outcome}`);
  try { await completeCloverAuthorization(req.tenantId!, req.session.staffUserId!, req.sessionID, req.query as Record<string, unknown>); back("connected"); }
  catch (e) {
    const reason = e instanceof CloverError ? e.reason : "provider";
    req.log.warn({ event: "clover_connect_failed", reason }, "Clover connection failed");
    back(reason);
  }
});

router.post("/admin/pos/clover/disconnect", requireStaff("owner"), async (req: TenantRequest, res) => {
  await disconnectClover(req.tenantId!);
  res.json(await cloverStatus(req.tenantId!));
});

export default router;
