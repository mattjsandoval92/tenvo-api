import {
  Router,
  type IRouter,
  type NextFunction,
  type Response,
} from "express";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { absoluteUrl } from "../config/base-urls";
import { stripeClient, BillingRequestError } from "../server/services/stripe-billing";
import {
  OwnerBillingError,
  getTapPassOwnerBillingStatus,
  linkTapPassMerchantAccountForTenant,
  listVerifiedTapPassClubPrices,
  mapVerifiedTapPassPrice,
} from "../server/services/owner-stripe-billing";
import { getTapPassBillingConfiguration } from "../server/stripe-client";

const router: IRouter = Router();

function requireTenantBillingAccess(
  req: TenantRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.tenantId) {
    res.status(403).json({
      error: "STAFF_TENANT_CONTEXT_REQUIRED",
      message: "Select a tenant context first.",
    });
    return;
  }
  if (req.session.staffRole !== "owner" && req.session.staffRole !== "platform_admin") {
    res.status(403).json({
      error: "OWNER_OR_PLATFORM_ADMIN_REQUIRED",
      message: "A tenant owner or platform admin in a selected tenant context is required.",
    });
    return;
  }
  next();
}

function requireSameOrigin(
  req: TenantRequest,
  res: Response,
  next: NextFunction,
): void {
  const origin = req.get("Origin");
  const requestOrigin = `${req.protocol}://${req.get("host")}`;
  if (!origin || origin !== requestOrigin) {
    res.status(403).json({
      error: "ORIGIN_NOT_ALLOWED",
      message: "This billing action must be submitted from the authenticated Tenvo workspace.",
    });
    return;
  }
  next();
}

function respondWithBillingError(
  error: unknown,
  req: TenantRequest,
  res: Response,
): void {
  if (error instanceof BillingRequestError || error instanceof OwnerBillingError) {
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  req.log.error(
    {
      tenantId: req.tenantId,
      errorType: error instanceof Error ? error.name : typeof error,
    },
    "Tenant Stripe billing request failed",
  );
  res.status(502).json({
    error: "STRIPE_REQUEST_FAILED",
    message: "The Stripe billing request could not be completed.",
  });
}

const tenantBillingAccess = [
  requireStaff("owner"),
  requireTenantBillingAccess,
] as const;

router.get(
  "/admin/stripe/billing/status",
  ...tenantBillingAccess,
  async (req: TenantRequest, res): Promise<void> => {
    try {
      res.set("Cache-Control", "no-store");
      res.json(await getTapPassOwnerBillingStatus(req.tenantId!));
    } catch (error) {
      respondWithBillingError(error, req, res);
    }
  },
);

router.post(
  "/admin/stripe/connect",
  ...tenantBillingAccess,
  requireSameOrigin,
  async (req: TenantRequest, res): Promise<void> => {
    try {
      const config = getTapPassBillingConfiguration();
      if (!config.credentialConfigured) {
        res.status(503).json({
          error: config.mode === "live"
            ? "TAPPASS_LIVE_CREDENTIAL_REQUIRED"
            : "TAPPASS_SANDBOX_CREDENTIAL_REQUIRED",
          message: `Configure the TapPass ${config.mode} Stripe credential before verifying its existing merchant.`,
        });
        return;
      }
      const stripe = await stripeClient();
      const linked = await linkTapPassMerchantAccountForTenant(
        req.tenantId!,
        stripe,
      );
      req.log.info(
        {
          tenantId: req.tenantId,
          connectedAccountId: linked.accountId,
          actorRole: req.session.staffRole,
        },
        "TapPass merchant linked to tenant",
      );
      if (linked.onboardingComplete) {
        res.json({
          accountId: linked.accountId,
          onboardingComplete: true,
          url: null,
        });
        return;
      }
      if (config.mode === "live") {
        res.status(409).json({
          error: "LIVE_MERCHANT_NOT_READY",
          message: "The existing live merchant is not fully enabled. No account or bank details were changed.",
        });
        return;
      }
      const link = await stripe.accountLinks.create({
        account: config.expectedConnectedAccountId,
        type: "account_onboarding",
        return_url: absoluteUrl("api", "/api/admin/stripe/connect/return"),
        refresh_url: absoluteUrl("api", "/api/admin/stripe/connect/refresh"),
      });
      res.json({
        accountId: linked.accountId,
        onboardingComplete: false,
        url: link.url,
      });
    } catch (error) {
      respondWithBillingError(error, req, res);
    }
  },
);

router.get(
  "/admin/stripe/connect/return",
  ...tenantBillingAccess,
  async (req: TenantRequest, res): Promise<void> => {
    try {
      const status = await getTapPassOwnerBillingStatus(req.tenantId!);
      res.redirect(
        absoluteUrl(
          "admin",
          `/admin?panel=clubtiers&onboarding=${status.onboardingComplete ? "complete" : "incomplete"}`,
        ),
      );
    } catch (error) {
      respondWithBillingError(error, req, res);
    }
  },
);

router.get(
  "/admin/stripe/connect/refresh",
  ...tenantBillingAccess,
  async (req: TenantRequest, res): Promise<void> => {
    try {
      const status = await getTapPassOwnerBillingStatus(req.tenantId!);
      const config = getTapPassBillingConfiguration();
      if (!status.linkedToTenant || !status.connectedAccountVerified) {
        res.redirect(
          absoluteUrl("admin", "/admin?panel=clubtiers&onboarding=unavailable"),
        );
        return;
      }
      if (status.onboardingComplete) {
        res.redirect(absoluteUrl("admin", "/admin?panel=clubtiers&onboarding=complete"));
        return;
      }
      if (config.mode === "live") {
        res.redirect(absoluteUrl("admin", "/admin?panel=clubtiers&onboarding=unavailable"));
        return;
      }
      const stripe = await stripeClient();
      const link = await stripe.accountLinks.create({
        account: config.expectedConnectedAccountId,
        type: "account_onboarding",
        return_url: absoluteUrl("api", "/api/admin/stripe/connect/return"),
        refresh_url: absoluteUrl("api", "/api/admin/stripe/connect/refresh"),
      });
      res.redirect(link.url);
    } catch (error) {
      respondWithBillingError(error, req, res);
    }
  },
);

router.get(
  "/admin/stripe/club-prices",
  ...tenantBillingAccess,
  async (req: TenantRequest, res): Promise<void> => {
    try {
      res.set("Cache-Control", "no-store");
      res.json(await listVerifiedTapPassClubPrices(req.tenantId!));
    } catch (error) {
      respondWithBillingError(error, req, res);
    }
  },
);

router.post(
  "/admin/stripe/club-prices/map",
  ...tenantBillingAccess,
  requireSameOrigin,
  async (req: TenantRequest, res): Promise<void> => {
    const body = req.body;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 2 ||
      typeof body.planId !== "string" ||
      typeof body.priceId !== "string"
    ) {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: "Provide exactly one planId and one verified priceId.",
      });
      return;
    }
    try {
      const result = await mapVerifiedTapPassPrice({
        tenantId: req.tenantId!,
        planId: body.planId,
        priceId: body.priceId,
      });
      req.log.info(
        {
          tenantId: req.tenantId,
          planId: body.planId,
          priceId: body.priceId,
          actorRole: req.session.staffRole,
        },
        "TapPass club price mapped to tenant plan",
      );
      res.json(result);
    } catch (error) {
      respondWithBillingError(error, req, res);
    }
  },
);

export default router;