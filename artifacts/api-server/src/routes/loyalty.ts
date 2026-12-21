// Plug-and-play loyalty: the owner's rewards editor and the public join page's data.
import { Router } from "express";
import { pool } from "@workspace/db";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { hasModule, presetOf } from "../server/tenant-modules";
import { resolvePublicTenantBySlug } from "../server/tenant-resolution";
import { normalizeBrandTokens } from "../server/brand-manager";
import { isMemberSmsConfigured } from "../server/member-sms-auth";
import { absoluteUrl, baseUrls } from "../config/base-urls";
import { cleanRewardList, saveTenantRewards, tenantRewards } from "../server/loyalty-rewards";
import { walletStatus } from "../server/wallet/config";
import { refreshTenantWalletPasses } from "../server/wallet/passes";
import { loyaltyWeeks } from "../server/loyalty-weekly";
import { registerEarnStatus } from "../server/register-earn";

const router = Router();

function joinUrl(slug: string): string | null {
  const path = `/join/${encodeURIComponent(slug)}`;
  return baseUrls.app ? absoluteUrl("app", path) : null;
}

/** The colors and logo a printed sign or the join page uses. */
function printBrand(tokens: unknown, features: unknown) {
  const brand = normalizeBrandTokens(tokens as any, presetOf(features as any));
  return {
    primary: brand.colors.primary,
    onPrimary: brand.colors.onPrimary,
    background: brand.colors.background,
    surface: brand.colors.surface,
    text: brand.colors.text,
    mutedText: brand.colors.mutedText,
    logoUrl: brand.assets?.logoWord?.url ?? brand.assets?.logoMark?.url ?? null,
  };
}

const notAvailable = (res: any) =>
  res.status(404).json({ error: "POINTS_NOT_AVAILABLE", message: "Turn on Loyalty points for this business first." });

router.get("/admin/loyalty/rewards", requireStaff("manager"), async (req: TenantRequest, res) => {
  if (!(await hasModule(req.tenantId, "points"))) return notAvailable(res);
  const { rewards, starter } = await tenantRewards(req.tenantId, { includeInactive: true });
  const tenant = (await pool.query("SELECT slug, name, brand_tokens, features FROM tenants WHERE id=$1", [req.tenantId])).rows[0];
  const slug = tenant?.slug as string | undefined;
  res.set("Cache-Control", "no-store");
  return res.json({
    rewards, starter, joinUrl: slug ? joinUrl(slug) : null, pointsPerDollar: 1, wallet: walletStatus(),
    // For the printed counter sign and staff card.
    business: tenant ? { name: tenant.name as string, brand: printBrand(tenant.brand_tokens, tenant.features) } : null,
    earnByHand: (await registerEarnStatus(req.tenantId!)).enabled,
  });
});

router.put("/admin/loyalty/rewards", requireStaff("manager"), async (req: TenantRequest, res) => {
  if (!req.tenantId) return res.status(400).json({ error: "TENANT_REQUIRED", message: "Pick a business first." });
  if (!(await hasModule(req.tenantId, "points"))) return notAvailable(res);
  const cleaned = cleanRewardList(req.body?.rewards);
  if (!cleaned.ok) return res.status(400).json({ error: "INVALID_REWARDS", message: cleaned.message });
  const saved = await saveTenantRewards(req.tenantId, cleaned.rewards);
  await pool.query(
    `INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,details)
     VALUES($1,$2,'loyalty.rewards_saved','tenant',$1,$3)`,
    [req.tenantId, req.principal?.staffUserId ?? null, { rewards: cleaned.rewards.map(({ key, points, active }) => ({ key, points, active })) }],
  );
  const tenantId = req.tenantId;
  setImmediate(() => {
    refreshTenantWalletPasses(tenantId).catch((error) => req.log.warn({ err: error }, "Wallet cards were not refreshed"));
  });
  return res.json({ rewards: saved.rewards, starter: saved.starter });
});

/** The owner's weekly view: joins, returning guests, points and redemptions per week. */
router.get("/admin/loyalty/weekly", requireStaff("manager"), async (req: TenantRequest, res) => {
  if (!req.tenantId) return res.status(400).json({ error: "TENANT_REQUIRED", message: "Pick a business first." });
  if (!(await hasModule(req.tenantId, "points"))) return notAvailable(res);
  res.set("Cache-Control", "no-store");
  return res.json(await loyaltyWeeks(req.tenantId, Number(req.query.weeks ?? 8)));
});

/** What the public join page needs: the business's name, colors, logo and current rewards. */
router.get("/loyalty/:slug/join", resolvePublicTenantBySlug, async (req: TenantRequest, res) => {
  const tenant = req.tenant;
  if (!tenant || !(await hasModule(tenant.id, "points"))) {
    return res.status(404).json({ error: "JOIN_NOT_AVAILABLE", message: "This rewards program is not open yet." });
  }
  const { rewards } = await tenantRewards(tenant.id);
  res.set("Cache-Control", "public, max-age=30");
  return res.json({
    tenantId: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    brand: printBrand(tenant.brandTokens, tenant.features),
    pointsPerDollar: 1,
    rewards: rewards.map(({ id, name, description, points }) => ({ id, name, description, points })),
    signIn: { sms: isMemberSmsConfigured(), email: true },
    wallet: walletStatus(),
  });
});

export default router;
