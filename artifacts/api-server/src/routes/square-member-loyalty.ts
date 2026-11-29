import { Router, type Response } from "express";
import { requireMember, type AuthenticatedMemberRequest } from "../middlewares/auth";
import { SquareError, type SquareEnvironment } from "../server/square/provider";
import { readSquareLoyaltyDashboard } from "../server/square/loyalty";
import { memberSnapshotKey, readMemberSnapshot } from "../server/square/member-snapshot-cache";
import { normalizeMemberPhone } from "../server/member-auth";
import { memberPilotEligibility, memberStillInPilot, type PilotEligibility } from "../server/square/pilot";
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

function fail(res: Response, error: unknown, eligibility: PilotEligibility): void {
  const reason = error instanceof SquareError ? error.reason : "storage";
  if (reason === "rate_limited") {
    const retryAfterSeconds = (error as SquareError).retryAfterSeconds ?? 30;
    res.setHeader("Retry-After", String(retryAfterSeconds));
    res.status(503).json({
      error: "SQUARE_RATE_LIMITED",
      message: "Square is busy right now. Your balance will load again shortly.",
      accountMatch: null,
      retryAfterSeconds,
      eligibility,
    });
    return;
  }
  const status = reason === "permissions" ? 503
    : reason === "provider" ? 502
      : reason === "storage" || reason === "setup_needed" || reason === "authorization"
        || reason === "invalid_selection" || reason === "program_unavailable" ? 503
        : reason === "not_found" ? 404
          : 409;
  const lastFour = eligibility.phoneLastFour ?? "";
  const accountMatch = reason === "not_found" ? "not_found" : reason === "ambiguous_customer" ? "ambiguous" : null;
  const message = reason === "not_found"
    ? `No Square Loyalty account uses your phone number ending in ${lastFour}. Give this number at the register to join, or ask staff to check the number on your Square Loyalty account.`
    : reason === "ambiguous_customer"
      ? `More than one Square Loyalty account uses your phone number ending in ${lastFour}. Ask restaurant staff to fix this in Square.`
      : reason === "provider"
        ? "Square Loyalty could not be loaded. Try again shortly."
        : "Square Loyalty is temporarily unavailable for this restaurant. Try again later.";
  const error_ = reason === "not_found" ? "SQUARE_ACCOUNT_NOT_FOUND"
    : reason === "ambiguous_customer" ? "SQUARE_ACCOUNT_AMBIGUOUS"
      : reason === "provider" ? "SQUARE_PROVIDER_UNAVAILABLE" : "SQUARE_LOYALTY_UNAVAILABLE";
  res.status(status).json({ error: error_, message, accountMatch, eligibility });
}

function notEligible(res: Response, eligibility: PilotEligibility): void {
  const [status, error] = eligibility.status === "phone_verification_required" ? [409, "VERIFIED_PHONE_REQUIRED"]
    : eligibility.status === "member_inactive" ? [403, "MEMBER_INACTIVE"]
      : eligibility.status === "square_unavailable" ? [503, "SQUARE_LOYALTY_UNAVAILABLE"]
        : [403, "SQUARE_LOYALTY_NOT_ENABLED"];
  res.status(status as number).json({ error, message: eligibility.message, eligibility });
}

async function eligibilityFor(req: AuthenticatedMemberRequest) {
  return memberPilotEligibility(req.tenantId!, {
    id: req.memberId,
    status: req.member.status,
    phone: req.member.phone,
    phoneVerifiedAt: req.member.phoneVerifiedAt,
  });
}

router.get("/me/square-loyalty/eligibility", requireMember, async (req, res): Promise<void> => {
  const member = req as AuthenticatedMemberRequest;
  try {
    res.json(await eligibilityFor(member));
  } catch (error) {
    req.log.warn({ operation: "square_member_pilot_eligibility", tenantId: member.tenantId,
      errorType: error instanceof Error ? error.name : typeof error }, "Square pilot eligibility check failed");
    res.status(503).json({ error: "SQUARE_LOYALTY_UNAVAILABLE", message: "Square Loyalty could not be checked. Try again shortly." });
  }
});

router.get("/me/square-loyalty", requireMember, async (req, res): Promise<void> => {
  const member = req as AuthenticatedMemberRequest;
  let eligibility: PilotEligibility;
  try {
    eligibility = await eligibilityFor(member);
  } catch {
    res.status(503).json({ error: "SQUARE_LOYALTY_UNAVAILABLE", message: "Square Loyalty could not be checked. Try again shortly." });
    return;
  }
  if (!eligibility.eligible) {
    notEligible(res, eligibility);
    return;
  }
  try {
    const tenantId = member.tenantId!;
    const phone = normalizeMemberPhone(member.member.phone ?? "");
    if (!phone) throw new SquareError("invalid_selection");
    const latestCursor = await latestSquareWebhookCursor(tenantId, environment);
    const read = await readMemberSnapshot(
      memberSnapshotKey(environment, tenantId, member.memberId, phone),
      latestCursor,
      () => readSquareLoyaltyDashboard(tenantId, environment, phone, { audience: "member" }),
    );
    const { loyaltyAccountId, customer: _customer, purchases: _purchases, notes: _notes, ...snapshot } = read.snapshot;
    const channelToken = createSquareLoyaltyChannelToken(
      tenantId,
      environment,
      loyaltyAccountId,
      { type: "member", id: member.memberId },
    );
    const retryAfterSeconds = read.freshness === "stale" ? read.staleRetryAfterSeconds : snapshot.retryAfterSeconds;
    if (retryAfterSeconds !== null && (read.freshness === "stale" || snapshot.dataStatus === "partial"))
      res.setHeader("Retry-After", String(retryAfterSeconds));
    res.json({
      ...snapshot,
      environment,
      freshness: read.freshness,
      retryAfterSeconds,
      // A stale snapshot keeps its own cursor so the stream replays newer changes.
      eventCursor: read.cursor,
      channelToken,
      guidance: eligibility.guidance,
      eligibility,
    });
  } catch (error) {
    req.log.warn({
      operation: "square_member_loyalty_read",
      tenantId: member.tenantId,
      reason: error instanceof SquareError ? error.reason : "storage",
    }, "Member Square Loyalty read did not complete");
    fail(res, error, eligibility);
  }
});

router.get("/me/square-loyalty/events", requireMember, async (req, res): Promise<void> => {
  const member = req as AuthenticatedMemberRequest;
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
  let eligibility: PilotEligibility;
  try {
    eligibility = await eligibilityFor(member);
  } catch {
    res.status(503).json({ error: "SQUARE_LOYALTY_UNAVAILABLE", message: "Square Loyalty could not be checked. Try again shortly." });
    return;
  }
  if (!eligibility.eligible) {
    notEligible(res, eligibility);
    return;
  }
  const tenantId = member.tenantId!, memberId = member.memberId;
  streamSquareLoyaltyUpdates(req, res, {
    tenantId,
    environment,
    loyaltyAccountId: accountId,
    after: rawCursor,
    // Removing a tester, disabling the pilot or deactivating the member closes open streams.
    stillAuthorized: () => memberStillInPilot(tenantId, memberId),
  });
});

export default router;
