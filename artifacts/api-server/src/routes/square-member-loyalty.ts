import { Router, type Response } from "express";
import { requireMember, type AuthenticatedMemberRequest } from "../middlewares/auth";
import { normalizeMemberPhone } from "../server/member-auth";
import { SquareError, type SquareEnvironment } from "../server/square/provider";
import { readSquareLoyaltyDashboard } from "../server/square/loyalty";
import {
  createSquareLoyaltyChannelToken,
  latestSquareWebhookCursor,
  streamSquareLoyaltyUpdates,
  verifySquareLoyaltyChannelToken,
} from "../server/square/webhooks";

const router = Router();
const environment: SquareEnvironment = "production";

router.use("/me/square-loyalty", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

function fail(res: Response, error: unknown): void {
  const reason = error instanceof SquareError ? error.reason : "storage";
  const status = reason === "permissions" ? 403
    : reason === "provider" ? 502
      : reason === "storage" || reason === "setup_needed" ? 503
        : reason === "not_found" ? 404
          : 409;
  const message = reason === "not_found"
    ? "No Square Loyalty account is linked to this verified member phone."
    : reason === "permissions"
      ? "The restaurant's Square connection needs the Loyalty read permission."
      : reason === "program_unavailable"
        ? "Square Loyalty is not available for this restaurant."
        : "Square Loyalty could not be loaded. Try again shortly.";
  res.status(status).json({ error: `SQUARE_${reason.toUpperCase()}`, message });
}

function memberPhone(req: AuthenticatedMemberRequest): string | null {
  if (!req.member.phoneVerifiedAt || !req.member.phone) return null;
  return normalizeMemberPhone(req.member.phone) ?? null;
}

router.get("/me/square-loyalty", requireMember, async (req, res): Promise<void> => {
  const member = req as AuthenticatedMemberRequest;
  if (member.member.status !== "active") {
    res.status(403).json({ error: "MEMBER_INACTIVE", message: "This member account cannot access Square Loyalty." });
    return;
  }
  const phone = memberPhone(member);
  if (!phone) {
    res.status(409).json({
      error: "VERIFIED_PHONE_REQUIRED",
      message: "Verify the phone number used for your Square Loyalty account first.",
    });
    return;
  }
  try {
    const tenantId = member.tenantId!;
    const eventCursor = await latestSquareWebhookCursor(tenantId, environment);
    const result = await readSquareLoyaltyDashboard(tenantId, environment, phone);
    const { loyaltyAccountId, customer: _customer, purchases: _purchases, notes: _notes, ...snapshot } = result;
    const channelToken = createSquareLoyaltyChannelToken(
      tenantId,
      environment,
      loyaltyAccountId,
      { type: "member", id: member.memberId },
    );
    res.json({ ...snapshot, environment, eventCursor, channelToken });
  } catch (error) {
    req.log.warn({
      operation: "square_member_loyalty_read",
      tenantId: member.tenantId,
      errorType: error instanceof Error ? error.name : typeof error,
    }, "Member Square Loyalty read did not complete");
    fail(res, error);
  }
});

router.get("/me/square-loyalty/events", requireMember, (req, res): void => {
  const member = req as AuthenticatedMemberRequest;
  if (member.member.status !== "active") {
    res.status(403).json({ error: "MEMBER_INACTIVE", message: "This member account cannot access Square Loyalty." });
    return;
  }
  const channel = typeof req.query.channel === "string" ? req.query.channel : "";
  const accountId = verifySquareLoyaltyChannelToken(
    channel,
    member.tenantId!,
    environment,
    { type: "member", id: member.memberId },
  );
  if (!accountId) {
    res.status(401).json({
      error: "SQUARE_LOYALTY_CHANNEL_INVALID",
      message: "Reload your Square Loyalty balance to reconnect live updates.",
    });
    return;
  }
  const header = req.get("Last-Event-ID");
  const rawCursor = header ?? (typeof req.query.after === "string" ? req.query.after : "0");
  if (!/^\d{1,19}$/.test(rawCursor) || BigInt(rawCursor) > 9223372036854775807n) {
    res.status(400).json({ error: "INVALID_EVENT_CURSOR" });
    return;
  }
  streamSquareLoyaltyUpdates(req, res, {
    tenantId: member.tenantId!,
    environment,
    loyaltyAccountId: accountId,
    after: rawCursor,
  });
});

export default router;
