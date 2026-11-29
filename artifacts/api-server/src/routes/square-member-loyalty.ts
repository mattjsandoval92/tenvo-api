import { Router, type Response } from "express";
import { requireMember, type AuthenticatedMemberRequest } from "../middlewares/auth";
import { SquareError, type SquareEnvironment } from "../server/square/provider";
import { readSquareLoyaltyDashboard } from "../server/square/loyalty";
import { memberSnapshotKey, readMemberSnapshot } from "../server/square/member-snapshot-cache";
import { normalizeMemberPhone } from "../server/member-auth";
import { memberPilotEligibility, memberStillInPilot, pilotSellerBinding, type PilotEligibility } from "../server/square/pilot";
import {
  EnrollmentError,
  enrollMemberInSquareLoyalty,
  memberEnrollmentView,
  phoneDigest,
} from "../server/square/enrollment";
import {
  createSquareLoyaltyChannelToken,
  latestSquareWebhookCursor,
  readSquareLoyaltyChannelToken,
  streamSquareLoyaltyUpdates,
} from "../server/square/webhooks";

const router = Router();
const environment: SquareEnvironment = "production";

router.use("/me/square-loyalty", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

function fail(res: Response, error: unknown, eligibility: PilotEligibility, action: "read" | "enroll" = "read"): void {
  const reason = error instanceof SquareError ? error.reason : "storage";
  if (reason === "rate_limited") {
    // A temporary Square limit: the restaurant is still connected and nothing is wrong with the member's account.
    const retryAfterSeconds = (error as SquareError).retryAfterSeconds ?? 30;
    res.setHeader("Retry-After", String(retryAfterSeconds));
    res.status(503).json({
      error: "SQUARE_RATE_LIMITED",
      message: action === "enroll"
        ? `Square is handling a lot of requests right now. Try joining again in ${retryAfterSeconds} seconds.`
        : `Square is handling a lot of requests right now. Your balance will load again in about ${retryAfterSeconds} seconds.`,
      temporary: true,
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
  res.status(status).json({ error: error_, message, temporary: reason === "provider", accountMatch, eligibility });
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
    const seller = await pilotSellerBinding(tenantId);
    if (!seller) throw new SquareError("authorization");
    const latestCursor = await latestSquareWebhookCursor(tenantId, environment);
    const read = await readMemberSnapshot(
      memberSnapshotKey(environment, tenantId, member.memberId, seller, phone),
      latestCursor,
      () => readSquareLoyaltyDashboard(tenantId, environment, phone, { audience: "member", seller }),
    );
    const {
      loyaltyAccountId, seller: readFrom, customer: _customer, purchases: _purchases, notes: _notes, ...snapshot
    } = read.snapshot;
    // Defense in depth: never serve a snapshot read from another seller binding.
    if (readFrom.merchantId !== seller.merchantId || readFrom.generation !== seller.generation)
      throw new SquareError("authorization");
    const channelToken = createSquareLoyaltyChannelToken(
      tenantId,
      environment,
      loyaltyAccountId,
      { type: "member", id: member.memberId },
      { merchantId: readFrom.merchantId, programId: readFrom.programId, phoneDigest: phoneDigest(tenantId, phone) },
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
      category: error instanceof SquareError ? error.category : null,
    }, "Member Square Loyalty read did not complete");
    fail(res, error, eligibility);
  }
});

router.get("/me/square-loyalty/events", requireMember, async (req, res): Promise<void> => {
  const member = req as AuthenticatedMemberRequest;
  const channel = typeof req.query.channel === "string" ? req.query.channel : "";
  const claims = readSquareLoyaltyChannelToken(
    channel,
    member.tenantId!,
    environment,
    { type: "member", id: member.memberId },
  );
  const currentPhone = normalizeMemberPhone(member.member.phone ?? "");
  // Member channels must carry a seller binding that still matches the member's verified phone.
  if (!claims?.binding || !currentPhone || claims.binding.phoneDigest !== phoneDigest(member.tenantId!, currentPhone)) {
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
  const binding = claims.binding;
  const seller = await pilotSellerBinding(tenantId).catch(() => null);
  if (!seller || seller.merchantId !== binding.merchantId) {
    res.status(401).json({
      error: "SQUARE_LOYALTY_CHANNEL_INVALID",
      message: "Reload your Square Loyalty balance to reconnect live updates.",
    });
    return;
  }
  streamSquareLoyaltyUpdates(req, res, {
    tenantId,
    environment,
    loyaltyAccountId: claims.loyaltyAccountId,
    after: rawCursor,
    merchantId: binding.merchantId,
    // Removing a tester, disabling the pilot, deactivating the member, changing the
    // verified phone or reconnecting another merchant closes open streams.
    stillAuthorized: () => memberStillInPilot(tenantId, memberId, { merchantId: binding.merchantId, phone: currentPhone }),
  });
});

function enrollmentFailure(res: Response, error: unknown, eligibility: PilotEligibility): void {
  if (error instanceof EnrollmentError) {
    res.status(error.status).json({
      error: error.code,
      message: error.message,
      accountMatch: error.code === "SQUARE_ACCOUNT_AMBIGUOUS" ? "ambiguous" : null,
      eligibility,
    });
    return;
  }
  if (error instanceof SquareError && error.reason === "permissions") {
    res.status(503).json({
      error: "SQUARE_LOYALTY_UNAVAILABLE",
      message: "This restaurant cannot add Square Loyalty members from the app right now. Give your phone number at the register to join.",
      accountMatch: null,
      eligibility,
    });
    return;
  }
  fail(res, error, eligibility, "enroll");
}

router.get("/me/square-loyalty/enrollment", requireMember, async (req, res): Promise<void> => {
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
    const view = await memberEnrollmentView(member.tenantId!, member.memberId, member.member.phone ?? null);
    res.json({ ...view, eligibility });
  } catch {
    res.status(503).json({ error: "SQUARE_LOYALTY_UNAVAILABLE", message: "Square Loyalty could not be checked. Try again shortly." });
  }
});

router.post("/me/square-loyalty/enrollment", requireMember, async (req, res): Promise<void> => {
  const member = req as AuthenticatedMemberRequest;
  const body = req.body;
  // Only an explicit enrollment confirmation is accepted; identity always comes from the session.
  if (!body || typeof body !== "object" || Array.isArray(body)
    || Object.keys(body).length !== 1 || body.confirmEnrollment !== true) {
    res.status(400).json({
      error: "ENROLLMENT_CONFIRMATION_REQUIRED",
      message: "Send exactly { \"confirmEnrollment\": true } to join Square Loyalty.",
    });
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
  const phone = member.member.phoneVerifiedAt ? normalizeMemberPhone(member.member.phone ?? "") : undefined;
  if (!phone) {
    notEligible(res, { ...eligibility, eligible: false, status: "phone_verification_required",
      message: "Verify the phone number you give at the register to join Square Loyalty.", guidance: null });
    return;
  }
  try {
    const result = await enrollMemberInSquareLoyalty(member.tenantId!, member.memberId, phone);
    req.log.info({ operation: "square_member_enrollment", tenantId: member.tenantId, status: result.status },
      "Member Square Loyalty enrollment step completed");
    if (result.status === "pending" && result.retryAfterSeconds !== null)
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
    res.status(result.status === "pending" ? 202 : 200).json({ ...result, eligibility });
  } catch (error) {
    req.log.warn({
      operation: "square_member_enrollment",
      tenantId: member.tenantId,
      reason: error instanceof EnrollmentError ? error.code : error instanceof SquareError ? error.reason : "storage",
      category: error instanceof SquareError ? error.category : null,
    }, "Member Square Loyalty enrollment did not complete");
    enrollmentFailure(res, error, eligibility);
  }
});

export default router;
