import { Router, type IRouter } from "express";
import { getPublicTenantConfig } from "../server/storage";
import { resolvePublicTenantBySlug } from "../server/tenant-resolution";
import type { TenantRequest } from "../server/request-context";

const router: IRouter = Router();

router.get(
  "/tenant/:slug",
  resolvePublicTenantBySlug,
  async (req: TenantRequest, res) => {
    if (!req.tenant) {
      res.status(400).json({
        error: "TENANT_REQUIRED",
        message: "A resolvable active tenant is required.",
      });
      return;
    }

    const config = await getPublicTenantConfig(req.tenant.id);
    if (!config) {
      res.status(400).json({
        error: "TENANT_REQUIRED",
        message: "The requested tenant is not active.",
      });
      return;
    }

    const etag = `"tenant-config-${config.config_version}"`;
    res.setHeader("Cache-Control", "public, max-age=30");
    res.setHeader("ETag", etag);
    if (req.get("If-None-Match") === etag) {
      res.status(304).end();
      return;
    }

    res.json(config);
  },
);

export default router;