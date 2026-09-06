import { Router, type IRouter } from "express";
import healthRouter from "./health";
import tenantRouter from "./tenant";
import authRouter from "./auth";
import membershipRouter from "./membership";
import stripeBillingRouter from "./stripe-billing";

const router: IRouter = Router();

router.use(healthRouter);
router.use(tenantRouter);
router.use(authRouter);
router.use(membershipRouter);
router.use(stripeBillingRouter);

export default router;
