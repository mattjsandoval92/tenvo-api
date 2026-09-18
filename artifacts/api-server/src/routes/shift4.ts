import { Router, raw } from "express";
import { verifyShift4 } from "../server/pos/shift4/authentication";
import { processShift4 } from "../server/pos/shift4/persistent-service";
import { LoyaltyError } from "../server/pos/shift4/local-ledger";
const router = Router();
router.post(
  /^\/v1\/(configuration|user|rewards|purchase\/submit|purchase\/void)$/,
  raw({ type: "application/json", limit: "256kb" }),
  async (req, res) => {
    if (process.env.SHIFT4_ENABLED !== "true") {
      res.status(503).json({ message: "Integration not enabled" });
      return;
    }
    const signature = req.get("x-signature") ?? "";
    if (
      !Buffer.isBuffer(req.body) ||
      !verifyShift4(
        {
          key: req.get("x-access-key") ?? "",
          signature,
          timestamp: req.get("x-timestamp") ?? "",
          method: req.method,
          path: req.originalUrl,
          raw: req.body,
        },
        {
          key: process.env.SHIFT4_CLIENT_ID ?? "",
          secret: process.env.SHIFT4_CLIENT_SECRET ?? "",
        },
      )
    ) {
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    try {
      const body = JSON.parse(req.body.toString("utf8"));
      res.json(await processShift4(req.path, body, signature.toLowerCase()));
    } catch (error) {
      const code =
        error instanceof LoyaltyError
          ? error.code
          : error instanceof SyntaxError
            ? "INVALID_JSON"
            : "PROCESSING_FAILED";
      res
        .status(code === "PROCESSING_FAILED" ? 500 : 422)
        .json({ message: code });
    }
  },
);
export default router;