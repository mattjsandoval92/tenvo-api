import memberReviewAuthRouter from './member-review-auth';
import memberDeletionRouter from "./member-deletion";
import {pushRouter} from "./push";
import {memberPreferencesRouter} from "./member-preferences";
import {launchFeaturesRouter} from "./launch-features";
import staffActivityRouter from "./staff-activity";
import { Router, type IRouter } from "express";
import healthRouter from "./health";
import ownerPaymentsRouter from "./owner-payments";
import tenantRouter from "./tenant";
import authRouter from "./auth";
import membershipRouter from "./membership";
import stripeBillingRouter from "./stripe-billing";
import adminContentRouter from "./admin-content";
import adminOperationsRouter from "./admin-operations";
import adminBrandRouter from "./admin-brand";
import adminMediaRouter from "./admin-media";
import clubRouter from "./club";

import overviewRouter from "./admin-overview";
import platformRouter from "./platform";

import shift4StatusRouter from "./shift4-status";
import purchasePointsRouter from "./purchase-points";
import ownerStripeBillingRouter from "./owner-stripe-billing";
import adminSocialsRouter from "./admin-socials";
import cbtRouter from "../cbt/router";
import adminPostsRouter from "./admin-posts";
import shopifyRouter from "./shopify";
import squareRouter from "./square";
import squareMemberLoyaltyRouter from "./square-member-loyalty";
import { rewardsTestAdminRouter, rewardsTestDeviceRouter } from "./rewards-test";

const router: IRouter = Router();
router.use(ownerPaymentsRouter);
router.use(squareRouter);
router.use(squareMemberLoyaltyRouter);
router.use(rewardsTestAdminRouter);
router.use(rewardsTestDeviceRouter);
router.use("/cbt",cbtRouter);
router.use(adminPostsRouter);
router.use(shopifyRouter);

router.use(launchFeaturesRouter);
router.use(pushRouter);
router.use(memberPreferencesRouter);
router.use(shift4StatusRouter);
router.use(purchasePointsRouter);
router.use(platformRouter);
router.use(overviewRouter);
router.use(healthRouter);
router.use(tenantRouter);
router.use(authRouter);
router.use(memberReviewAuthRouter);
router.use(memberDeletionRouter);
router.use(clubRouter);
router.use(staffActivityRouter);
router.use(membershipRouter);
router.use(ownerStripeBillingRouter);
router.use(adminSocialsRouter);
router.use(stripeBillingRouter);
router.use(adminContentRouter);
router.use(adminOperationsRouter);
// Before the brand router: its /assets/* handler 404s anything that is not a brand asset.
router.use(adminMediaRouter);
router.use(adminBrandRouter);

export default router;
