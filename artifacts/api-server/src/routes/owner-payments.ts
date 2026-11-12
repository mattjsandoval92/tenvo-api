import { Router, type IRouter } from "express";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { ownerPayments, paymentFilters, PaymentsError } from "../server/services/owner-payments";

const router: IRouter = Router();
router.get("/admin/payments", requireStaff("owner"), async (req: TenantRequest, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  try {
    const filters = paymentFilters(req.query); // Reject tenant/account overrides, arrays and unknown filters.
    res.json(await ownerPayments(req.tenantId!, filters));
  } catch (error) {
    const known = error instanceof PaymentsError;
    const reason = known ? error.code : "PAYMENTS_PROVIDER_UNAVAILABLE";
    req.log.warn({ operation: "owner_payments_read", tenantId: req.tenantId, reason }, "Membership payments could not be loaded");
    res.status(known ? error.status : 503).json({
      error: reason,
      message: known ? error.message : "Membership payments could not be verified with Stripe. Refresh or ask the Tenvo administrator to check the Stripe configuration and read permissions.",
    });
  }
});
export default router;
