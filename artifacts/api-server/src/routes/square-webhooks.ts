import { Router, type Request, type Response } from "express";
import { environmentSchema, type SquareEnvironment } from "../server/square/provider";
import {
  parseSquareLoyaltyNotification,
  persistSquareLoyaltyNotification,
  squareWebhookConfiguration,
  verifySquareWebhookSignature,
} from "../server/square/webhooks";
import { persistRewardsTestNotification } from "../server/rewards-test/webhooks";

const router = Router();

export async function squareWebhookHandler(req: Request, res: Response): Promise<void> {
  const environment = environmentSchema.safeParse(req.params.environment);
  if (!environment.success) {
    res.status(404).end();
    return;
  }
  const config = squareWebhookConfiguration(environment.data);
  if (config.missing.length || !config.notificationUrl) {
    req.log.warn({ operation: "square_webhook", environment: environment.data, reason: "configuration_missing" },
      "Square webhook is not configured");
    res.status(503).json({ error: "SQUARE_WEBHOOK_NOT_CONFIGURED" });
    return;
  }
  const rawBody = Buffer.isBuffer(req.body) ? req.body : null;
  if (!rawBody || rawBody.length === 0 || rawBody.length > 256 * 1024) {
    res.status(400).json({ error: "INVALID_WEBHOOK_BODY" });
    return;
  }
  const squareEnvironment = req.get("square-environment");
  const expectedEnvironment = environment.data === "sandbox" ? "Sandbox" : "Production";
  if (squareEnvironment?.toLowerCase() !== expectedEnvironment.toLowerCase()) {
    res.status(401).json({ error: "SQUARE_WEBHOOK_ENVIRONMENT_MISMATCH" });
    return;
  }
  if (!verifySquareWebhookSignature(rawBody, req.get("x-square-hmacsha256-signature"),
    config.signatureKey, config.notificationUrl)) {
    req.log.warn({ operation: "square_webhook", environment: environment.data, reason: "signature_invalid" },
      "Square webhook signature verification failed");
    res.status(401).json({ error: "SQUARE_WEBHOOK_SIGNATURE_INVALID" });
    return;
  }
  const notification = parseSquareLoyaltyNotification(rawBody);
  if (!notification) {
    res.status(400).json({ error: "INVALID_SQUARE_LOYALTY_NOTIFICATION" });
    return;
  }
  try {
    if (environment.data === "sandbox") {
      const rewardsResult = await persistRewardsTestNotification(notification);
      if (rewardsResult === "accepted" || rewardsResult === "duplicate") {
        res.status(200).json({ received: true, duplicate: rewardsResult === "duplicate", rewardsTest: true });
        return;
      }
      if (rewardsResult === "collision") {
        req.log.error({ operation: "square_webhook", environment: environment.data,
          eventType: notification.type, outcome: rewardsResult },
        "Sandbox event identifier collided across Rewards-test workspaces");
        res.status(200).json({ received: true, matched: false });
        return;
      }
      if (rewardsResult === "ignored") {
        res.status(200).json({ received: true, matched: false });
        return;
      }
    }
    const result = await persistSquareLoyaltyNotification(environment.data, notification);
    if (result === "unmatched") {
      req.log.warn({ operation: "square_webhook", environment: environment.data,
        eventType: notification.type, outcome: result },
      "Verified Square webhook did not match an active seller connection");
      res.status(200).json({ received: true, matched: false });
      return;
    }
    if (result === "collision") {
      req.log.error({ operation: "square_webhook", environment: environment.data,
        eventType: notification.type, outcome: result },
      "Square webhook event identifier collided across sellers");
      res.status(200).json({ received: true, matched: false });
      return;
    }
    res.status(200).json({ received: true, duplicate: result === "duplicate" });
  } catch (error) {
    req.log.error({ operation: "square_webhook", environment: environment.data,
      errorType: error instanceof Error ? error.name : typeof error },
    "Square webhook could not be durably recorded");
    res.status(503).json({ error: "SQUARE_WEBHOOK_TEMPORARILY_UNAVAILABLE" });
  }
}

router.post("/:environment", squareWebhookHandler);
export default router;
