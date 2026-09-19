import { Router, type IRouter } from "express";
import healthRouter from "./health";
import tenantRouter from "./tenant";
import authRouter from "./auth";
import membershipRouter from "./membership";
import stripeBillingRouter from "./stripe-billing";
import adminContentRouter from "./admin-content";
import adminOperationsRouter from "./admin-operations";
import adminBrandRouter from "./admin-brand";

import overviewRouter from "./admin-overview";
import platformRouter from "./platform";

import shift4StatusRouter from "./shift4-status";
import purchasePointsRouter from "./purchase-points";

const router: IRouter = Router();

router.use(shift4StatusRouter);
router.use(purchasePointsRouter);
router.use(platformRouter);
router.use(overviewRouter);
router.use(healthRouter);
router.use(tenantRouter);
router.use(authRouter);
router.use(membershipRouter);
router.use(stripeBillingRouter);
router.use(adminContentRouter);
router.use(adminOperationsRouter);
router.use(adminBrandRouter);

export default router;
