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
  linkTapPassTestAccountForTenant,
  listVerifiedTapPassClubPrices,
  mapVerifiedTapPassPrice,
} from "../server/services/owner-stripe-billing";
import { getTapPassSandboxConfiguration } from "../server/stripe-client";
import { TAPPASS_CONNECTED_TEST_ACCOUNT_ID } from "../server/stripe-client";

const router: IRouter = Router();

function requireActualTenantOwner(
  req: TenantRequest,
  res: Response,
  next: NextFunction,
): void {
  if (req.session.staffRole !== "owner") {
    res.status(403).json({
      error: "OWNER_REQUIRED",
      message: "Only a tenant owner can manage Stripe billing.",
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
    "Owner Stripe billing request failed",
  );
  res.status(502).json({
    error: "STRIPE_REQUEST_FAILED",
    message: "The Stripe billing request could not be completed.",
  });
}

const ownerOnly = [requireStaff("owner"), requireActualTenantOwner] as const;

router.get(
  "/admin/stripe/billing/status",
  ...ownerOnly,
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
  ...ownerOnly,
  requireSameOrigin,
  async (req: TenantRequest, res): Promise<void> => {
    try {
      const config = getTapPassSandboxConfiguration();
      if (!config.credentialConfigured) {
        res.status(503).json({
          error: "TAPPASS_SANDBOX_CREDENTIAL_REQUIRED",
          message: "Configure the TapPass sandbox Stripe credential before connecting its existing merchant.",
        });
        return;
      }
      const stripe = await stripeClient();
      const linked = await linkTapPassTestAccountForTenant(
        req.tenantId!,
        stripe,
      );
      if (linked.onboardingComplete) {
        res.json({
          accountId: linked.accountId,
          onboardingComplete: true,
          url: null,
        });
        return;
      }
      const link = await stripe.accountLinks.create({
        account: TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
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
  ...ownerOnly,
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
  ...ownerOnly,
  async (req: TenantRequest, res): Promise<void> => {
    try {
      const status = await getTapPassOwnerBillingStatus(req.tenantId!);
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
      const stripe = await stripeClient();
      const link = await stripe.accountLinks.create({
        account: TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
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
  ...ownerOnly,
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
  ...ownerOnly,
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
      res.json(
        await mapVerifiedTapPassPrice({
          tenantId: req.tenantId!,
          planId: body.planId,
          priceId: body.priceId,
        }),
      );
    } catch (error) {
      respondWithBillingError(error, req, res);
    }
  },
);

export default router;