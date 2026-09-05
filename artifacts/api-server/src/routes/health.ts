import { Router, type IRouter } from "express";
import { baseUrls } from "../config/base-urls";
import type { HealthCheckResponse } from "../shared/types";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  const data: HealthCheckResponse = {
    status: "ok",
    baseUrls,
  };
  res.json(data);
});

export default router;
