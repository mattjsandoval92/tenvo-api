import { Router, type IRouter } from "express";
import healthRouter from "./health";
import tenantRouter from "./tenant";
import authRouter from "./auth";
import membershipRouter from "./membership";
import stripeBillingRouter from "./stripe-billing";
import adminContentRouter from "./admin-content";
import adminOperationsRouter from "./admin-operations";
import adminBrandRouter from "./admin-brand";
import campaignsRouter from "./campaigns";

const router: IRouter = Router();

router.use(healthRouter);
router.use(tenantRouter);
router.use(authRouter);
router.use(membershipRouter);
router.use(stripeBillingRouter);
router.use(adminContentRouter);
router.use(adminOperationsRouter);
router.use(adminBrandRouter);
router.use(campaignsRouter);

export default router;
