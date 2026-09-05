import { Router, type IRouter } from "express";
import healthRouter from "./health";
import tenantRouter from "./tenant";
import { resolveTenant } from "../server/tenant-resolution";

const router: IRouter = Router();

router.use(healthRouter);
router.use(tenantRouter);
router.use(resolveTenant);

export default router;
