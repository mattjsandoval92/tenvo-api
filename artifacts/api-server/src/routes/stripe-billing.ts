import { isAllowedNativeReturn, nativeReturnPage } from "../server/native-checkout-return";
import { Router, type IRouter } from "express";
import { requireMember, requireStaff, type AuthenticatedMemberRequest } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import {
  BillingRequestError,
  cancelSubscriptionAtPeriodEnd,
  completeConnectOnboarding,
  createConnectAccountLink,
  createFreeSubscription,
  createSubscriptionCheckout,
  isComplimentaryLoyaltyPlan,
  stripeClient,
} from "../server/services/stripe-billing";
import { absoluteUrl } from "../config/base-urls";
import { createMemberCheckoutReturnState } from "../server/member-checkout-return";

const router: IRouter = Router();
router.get("/memberships/checkout-return", (req, res) => {
 const appUrl=req.query.app;
 res.setHeader("Cache-Control","no-store");
 res.setHeader("Referrer-Policy","no-referrer");
 res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
 if(!isAllowedNativeReturn(appUrl)){res.status(400).send("This app return link is unavailable. Return to the app manually; do not pay again.");return;}
 res.type("html").send(nativeReturnPage(appUrl,req.query.checkout === "cancelled"));
});


function billingError(
  error: unknown,
  req: TenantRequest,
  res: Parameters<Parameters<IRouter["post"]>[1]>[1],
): void {
  if (error instanceof BillingRequestError) {
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  req.log.error(
    { errorType: error instanceof Error ? error.name : typeof error },
    "Stripe billing request failed",
  );
  res.status(502).json({
    error: "STRIPE_REQUEST_FAILED",
    message: "The billing request could not be completed.",
  });
}

router.post(
  "/admin/stripe/connect",
  requireStaff("owner"),
  async (req: TenantRequest, res) => {
    try {
      const stripe = await stripeClient();
      const link = await createConnectAccountLink(req.tenantId!, stripe);
      req.log.info({ tenantId: req.tenantId }, "Stripe onboarding link created");
      res.json({ url: link.url });
    } catch (error) {
      billingError(error, req, res);
    }
  },
);

router.get(
  "/admin/stripe/connect/return",
  requireStaff("owner"),
  async (req: TenantRequest, res) => {
    try {
      const stripe = await stripeClient();
      const complete = await completeConnectOnboarding(req.tenantId!, stripe);
      req.log.info(
        { tenantId: req.tenantId, onboardingComplete: complete },
        "Stripe onboarding return handled",
      );
      res.redirect(
        absoluteUrl(
          "admin",
          `/billing/stripe?onboarding=${complete ? "complete" : "incomplete"}`,
        ),
      );
    } catch (error) {
      billingError(error, req, res);
    }
  },
);

router.get(
  "/admin/stripe/connect/refresh",
  requireStaff("owner"),
  async (req: TenantRequest, res) => {
    try {
      const stripe = await stripeClient();
      const link = await createConnectAccountLink(req.tenantId!, stripe);
      res.redirect(link.url);
    } catch (error) {
      billingError(error, req, res);
    }
  },
);

router.post(
  "/memberships/subscribe",
  requireMember,
  async (req: AuthenticatedMemberRequest, res) => {
    const planId = typeof req.body?.planId === "string" ? req.body.planId : "";
    if (!planId) {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: "planId is required.",
      });
      return;
    }
    try {
      if (await isComplimentaryLoyaltyPlan(req.tenantId!, planId)) {
        const freeSubscription = await createFreeSubscription(
          req.tenantId!,
          req.memberId,
          planId,
        );
        if (freeSubscription) {
          req.log.info(
            { tenantId: req.tenantId, memberId: req.memberId, planId },
            "Free membership activated",
          );
          res.status(201).json(freeSubscription);
          return;
        }
      }
      const nativeReturnUrl = req.body?.nativeReturnUrl;
      if(nativeReturnUrl !== undefined && (req.memberAuthMethod !== "bearer" || !isAllowedNativeReturn(nativeReturnUrl))){
        res.status(400).json({error:"NATIVE_RETURN_INVALID",message:"This app preview link needs updating. Please reopen the current preview."});return;
      }
      const stripe = await stripeClient();
      const returnState =
        req.memberAuthMethod === "cookie" && req.memberSession
          ? createMemberCheckoutReturnState({
              sessionId: req.memberSession.id,
              tenantId: req.memberSession.tenantId,
              memberId: req.memberSession.memberId,
              expiresAt: req.memberSession.expiresAt,
            })
          : undefined;
      const session = returnState
        ? await createSubscriptionCheckout(
            req.tenantId!,
            req.memberId,
            planId,
            stripe,
            returnState,
          )
        : nativeReturnUrl
          ? await createSubscriptionCheckout(req.tenantId!, req.memberId, planId, stripe, undefined, nativeReturnUrl)
          : await createSubscriptionCheckout(req.tenantId!, req.memberId, planId, stripe);
      req.log.info(
        { tenantId: req.tenantId, memberId: req.memberId, planId },
        "Stripe Checkout session created",
      );
      res.status(201).json({ checkoutUrl: session.url, sessionId: session.id });
    } catch (error) {
      billingError(error, req, res);
    }
  },
);

router.post(
  "/memberships/cancel",
  requireMember,
  async (req: AuthenticatedMemberRequest, res) => {
    try {
      const stripe = await stripeClient();
      const result = await cancelSubscriptionAtPeriodEnd(
        req.tenantId!,
        req.memberId,
        stripe,
      );
      req.log.info(
        { tenantId: req.tenantId, memberId: req.memberId, membershipId: result.membershipId },
        "Stripe subscription scheduled for period-end cancellation",
      );
      res.json({
        status: "active",
        cancelAtPeriodEnd: true,
        currentPeriodEnd: result.currentPeriodEnd.toISOString(),
      });
    } catch (error) {
      billingError(error, req, res);
    }
  },
);

export default router;