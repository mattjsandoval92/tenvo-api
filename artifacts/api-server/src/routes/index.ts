import { Router, type IRouter } from "express";
import healthRouter from "./health";
import tenantRouter from "./tenant";
import authRouter from "./auth";

const router: IRouter = Router();

router.use(healthRouter);
router.use(tenantRouter);
router.use(authRouter);

export default router;
