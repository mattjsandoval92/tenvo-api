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

const router: IRouter = Router();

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
