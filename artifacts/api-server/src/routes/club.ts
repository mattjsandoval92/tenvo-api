import { createHash } from "node:crypto";
import {
  Router,
  type IRouter,
  type NextFunction,
  type Response,
} from "express";
import { asc, eq, sql } from "drizzle-orm";
import {
  clubLookupRateLimits,
  db,
  events,
} from "@workspace/db";
import {
  requireMember,
  requireStaff,
  type AuthenticatedMemberRequest,
} from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import {
  getOrCreateMemberIdentification,
  IdentificationMemberNotFoundError,
  MemberCodeCapacityExhaustedError,
} from "../server/services/member-identification";
import { getTenantMode } from "../server/services/tenant-mode";
import {
  ClubTierConflictError,
  ClubTierTenantScopeError,
  installHammerClubTiers,
} from "../server/services/club-tiers";

const router: IRouter = Router();
router.use(["/me/identification", "/staff/club", "/admin/club", "/club"], (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const lookupLimit = 20;
const lookupWindowMs = 60_000;
const clubModeDisabledResponse = {
  error: "FEATURE_DISABLED_IN_LOYALTY_MODE",
  message: "This feature is available only in club mode.",
};

function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

function normalizeQrToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let token = value;
  if (value.startsWith("tenvo:")) {
    const prefix = "tenvo:member:";
    if (!value.startsWith(prefix)) return undefined;
    token = value.slice(prefix.length);
  }
  if (token.length < 32 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return undefined;
  }
  return token;
}

async function requireClubMode(
  req: TenantRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.tenantId) {
    res.status(403).json({
      error: "TENANT_CONTEXT_REQUIRED",
      message: "A tenant context is required.",
    });
    return;
  }
  try {
    if ((await getTenantMode(req.tenantId)) !== "club") {
      res.status(403).json(clubModeDisabledResponse);
      return;
    }
    next();
  } catch {
    req.log.error({ tenantId: req.tenantId }, "Club mode verification failed");
    res.status(500).json({
      error: "TENANT_MODE_LOOKUP_FAILED",
      message: "Unable to verify the tenant operating mode.",
    });
  }
}

function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function consumeLookupAttempt(
  tenantId: string,
  staffUserId: string,
  ipAddress: string,
): Promise<boolean> {
  const windowStartedAt = new Date(
    Math.floor(Date.now() / lookupWindowMs) * lookupWindowMs,
  );
  return db.transaction(async (tx) => {
    const counts = await tx
      .insert(clubLookupRateLimits)
      .values([
        {
          tenantId,
          scope: "staff",
          keyHash: hashKey(`${tenantId}:staff:${staffUserId}`),
          windowStartedAt,
          count: 1,
        },
        {
          tenantId,
          scope: "ip",
          keyHash: hashKey(`${tenantId}:ip:${ipAddress}`),
          windowStartedAt,
          count: 1,
        },
      ])
      .onConflictDoUpdate({
        target: [
          clubLookupRateLimits.tenantId,
          clubLookupRateLimits.scope,
          clubLookupRateLimits.keyHash,
          clubLookupRateLimits.windowStartedAt,
        ],
        set: { count: sql`${clubLookupRateLimits.count} + 1` },
      })
      .returning({ count: clubLookupRateLimits.count });
    return counts.length === 2 && counts.every(({ count }) => count <= lookupLimit);
  });
}

type MatchedMember = { id: string; name: string; status: string };

async function findMemberByIdentifier(
  tenantId: string,
  selector: { code: string } | { qrToken: string } | { phone: string },
): Promise<{ member?: MatchedMember; ambiguous?: boolean }> {
  if ("phone" in selector) {
    const result = await db.execute(sql`
      SELECT id, name, status
      FROM members
      WHERE tenant_id = ${tenantId}
        AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = ${selector.phone}
      ORDER BY id
      LIMIT 2
    `);
    const matches = rows<MatchedMember>(result);
    if (matches.length > 1) return { ambiguous: true };
    return { member: matches[0] };
  }

  const keyColumn = "code" in selector ? "lookup_code" : "qr_token";
  const keyValue = "code" in selector ? selector.code : selector.qrToken;
  const result = await db.execute(sql`
    SELECT m.id, m.name, m.status
    FROM member_identifiers i
    JOIN members m ON m.id = i.member_id AND m.tenant_id = i.tenant_id
    WHERE i.tenant_id = ${tenantId}
      AND i.${sql.raw(keyColumn)} = ${keyValue}
    LIMIT 1
  `);
  return { member: rows<MatchedMember>(result)[0] };
}

type MembershipRow = {
  id: string;
  tier: string;
  status: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  periodCurrent: boolean;
  cancelAtPeriodEnd: boolean;
  paymentSource: string;
  program: string;
};

async function membershipForMember(
  tenantId: string,
  memberId: string,
  mode?: "loyalty" | "club",
): Promise<MembershipRow | null> {
  const result = await db.execute(sql`
    SELECT
      ms.id,
      p.name AS tier,
      CASE
        WHEN ms.status = 'active' AND ms.current_period_end <= now()
          THEN 'expired'
        ELSE ms.status
      END AS status,
      ms.current_period_start AS "currentPeriodStart",
      ms.current_period_end AS "currentPeriodEnd",
      (
        ms.current_period_start <= now()
        AND ms.current_period_end > now()
      ) AS "periodCurrent",
      COALESCE((to_jsonb(ms)->>'cancel_at_period_end')::boolean, false)
        AS "cancelAtPeriodEnd",
      ms.payment_source AS "paymentSource",
      p.program
    FROM memberships ms
    JOIN plans p ON p.id = ms.plan_id AND p.tenant_id = ms.tenant_id
    WHERE ms.tenant_id = ${tenantId} AND ms.member_id = ${memberId}
    ORDER BY
      (
        ${mode === "club"}
        AND p.program = 'club'
        AND ms.status = 'active'
        AND ms.payment_source IN ('stripe', 'pos')
        AND ms.current_period_start <= now()
        AND ms.current_period_end > now()
      ) DESC,
      (ms.status = 'active' AND ms.current_period_end > now()) DESC,
      ms.current_period_end DESC,
      ms.created_at DESC
    LIMIT 1
  `);
  return rows<MembershipRow>(result)[0] ?? null;
}

router.get(
  "/me/identification",
  requireMember,
  async (req: AuthenticatedMemberRequest, res): Promise<void> => {
    try {
      const identifier = await getOrCreateMemberIdentification(
        req.tenantId!,
        req.memberId,
      );
      const mode = await getTenantMode(req.tenantId!);
      const membership = await membershipForMember(
        req.tenantId!,
        req.memberId,
        mode,
      );
      res.json({
        lookupCode: identifier.lookupCode,
        qrToken: identifier.qrToken,
        qrPayload: `tenvo:member:${identifier.qrToken}`,
        member: { id: req.member.id, name: req.member.name },
        membership: membership
          ? {
              id: membership.id,
              tier: membership.tier,
              status: membership.status,
              currentPeriodEnd: new Date(membership.currentPeriodEnd).toISOString(),
              cancelAtPeriodEnd: membership.cancelAtPeriodEnd,
            }
          : null,
      });
    } catch (error) {
      if (error instanceof MemberCodeCapacityExhaustedError) {
        res.status(409).json({
          error: error.code,
          message: error.message,
        });
        return;
      }
      if (error instanceof IdentificationMemberNotFoundError) {
        res.status(404).json({
          error: "MEMBER_NOT_FOUND",
          message: "The authenticated member could not be found.",
        });
        return;
      }
      req.log.error({ tenantId: req.tenantId }, "Member identification failed");
      res.status(500).json({
        error: "IDENTIFICATION_UNAVAILABLE",
        message: "Member identification could not be loaded.",
      });
    }
  },
);

router.get(
  "/staff/club/events",
  requireStaff(),
  requireClubMode,
  async (req: TenantRequest, res): Promise<void> => {
    const result = await db
      .select({
        id: events.id,
        title: events.title,
        startAt: events.startAt,
        endAt: events.endAt,
        locationId: events.locationId,
      })
      .from(events)
      .where(eq(events.tenantId, req.tenantId!))
      .orderBy(asc(events.startAt));
    res.json({ events: result });
  },
);

router.post(
  "/staff/club/lookup",
  requireStaff(),
  requireClubMode,
  async (req: TenantRequest, res): Promise<void> => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: "Provide exactly one code, qrToken, or phone.",
      });
      return;
    }
    const keys = Object.keys(body);
    const identifierKeys = ["code", "qrToken", "phone"].filter((key) =>
      Object.prototype.hasOwnProperty.call(body, key),
    );
    if (
      keys.some((key) => !["code", "qrToken", "phone", "eventId"].includes(key)) ||
      identifierKeys.length !== 1
    ) {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: "Provide exactly one code, qrToken, or phone.",
      });
      return;
    }

    let selector: { code: string } | { qrToken: string } | { phone: string };
    if (identifierKeys[0] === "code") {
      if (typeof body.code !== "string" || !/^[0-9]{4}$/.test(body.code)) {
        res.status(400).json({
          error: "INVALID_REQUEST",
          message: "A four-digit lookup code is required.",
        });
        return;
      }
      selector = { code: body.code };
    } else if (identifierKeys[0] === "qrToken") {
      const qrToken = normalizeQrToken(body.qrToken);
      if (!qrToken) {
        res.status(400).json({
          error: "INVALID_REQUEST",
          message: "A valid QR identifier token is required.",
        });
        return;
      }
      selector = { qrToken };
    } else {
      const phone =
        typeof body.phone === "string" ? body.phone.replace(/\D/g, "") : "";
      if (phone.length < 7 || phone.length > 15) {
        res.status(400).json({
          error: "INVALID_REQUEST",
          message: "A valid phone number is required.",
        });
        return;
      }
      selector = { phone };
    }

    const eventId = body.eventId;
    if (eventId !== undefined && !isUuid(eventId)) {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: "eventId must be a valid UUID.",
      });
      return;
    }

    const staffUserId = req.principal?.staffUserId;
    if (!staffUserId) {
      res.status(403).json({
        error: "STAFF_AUTH_REQUIRED",
        message: "Staff authentication is required.",
      });
      return;
    }
    if (
      !(await consumeLookupAttempt(
        req.tenantId!,
        staffUserId,
        req.ip || "unknown",
      ))
    ) {
      res.status(429).json({
        error: "LOOKUP_RATE_LIMITED",
        message: "Too many lookup attempts. Try again shortly.",
      });
      return;
    }

    if (eventId) {
      const eventResult = await db.execute(sql`
        SELECT id FROM events WHERE id = ${eventId} AND tenant_id = ${req.tenantId!}
        LIMIT 1
      `);
      if (!rows(eventResult)[0]) {
        res.status(404).json({
          error: "EVENT_NOT_FOUND",
          message: "The event could not be found.",
        });
        return;
      }
    }

    const { member, ambiguous } = await findMemberByIdentifier(
      req.tenantId!,
      selector,
    );
    if (ambiguous) {
      res.status(409).json({
        error: "PHONE_AMBIGUOUS",
        message: "More than one member matches that phone number.",
      });
      return;
    }
    if (!member) {
      res.status(404).json({
        error: "MEMBER_NOT_FOUND",
        message: "No member matched that identifier.",
      });
      return;
    }

    const mode = await getTenantMode(req.tenantId!);
    const membership = await membershipForMember(
      req.tenantId!,
      member.id,
      mode,
    );
    const eligible = Boolean(
      membership &&
        member.status === "active" &&
        membership.status === "active" &&
        membership.periodCurrent &&
        (mode === "club"
          ? membership.program === "club" &&
            membership.paymentSource !== "comp"
          : true),
    );
    let alreadyCheckedIn = false;
    if (eventId) {
      const checkIn = await db.execute(sql`
        SELECT id FROM club_check_ins
        WHERE tenant_id = ${req.tenantId!}
          AND event_id = ${eventId} AND member_id = ${member.id}
        LIMIT 1
      `);
      alreadyCheckedIn = Boolean(rows(checkIn)[0]);
    }

    res.json({
      member: { id: member.id, name: member.name },
      membership: membership
        ? {
            id: membership.id,
            tier: membership.tier,
            status: membership.status,
            currentPeriodEnd: membership.currentPeriodEnd,
            cancelAtPeriodEnd: membership.cancelAtPeriodEnd,
          }
        : null,
      eligible,
      alreadyCheckedIn,
    });
  },
);

router.post(
  "/staff/club/check-ins",
  requireStaff(),
  async (req: TenantRequest, res): Promise<void> => {
    const body = req.body;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 3 ||
      Object.keys(body).some(
        (key) => !["eventId", "memberId", "confirm"].includes(key),
      ) ||
      !isUuid(body.eventId) ||
      !isUuid(body.memberId) ||
      body.confirm !== true
    ) {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: "eventId, memberId, and confirm:true are required.",
      });
      return;
    }

    const tenantId = req.tenantId!;
    const staffUserId = req.principal?.staffUserId;
    if (!staffUserId) {
      res.status(403).json({
        error: "STAFF_AUTH_REQUIRED",
        message: "Staff authentication is required.",
      });
      return;
    }

    const outcome = await db.transaction(async (tx) => {
      const eventResult = await tx.execute(sql`
        SELECT id FROM events WHERE id = ${body.eventId} AND tenant_id = ${tenantId}
        LIMIT 1
      `);
      if (!rows(eventResult)[0]) return { kind: "event-not-found" as const };

      const memberResult = await tx.execute(sql`
        SELECT id FROM members WHERE id = ${body.memberId} AND tenant_id = ${tenantId}
          AND status = 'active'
        LIMIT 1
      `);
      if (!rows(memberResult)[0]) return { kind: "member-not-found" as const };

      const previous = await tx.execute(sql`
        SELECT id, event_id AS "eventId", member_id AS "memberId",
          checked_in_at AS "checkedInAt", staff_user_id AS "staffUserId"
        FROM club_check_ins
        WHERE tenant_id = ${tenantId}
          AND event_id = ${body.eventId} AND member_id = ${body.memberId}
        LIMIT 1
      `);
      const previousCheckIn = rows<Record<string, unknown>>(previous)[0];
      if (previousCheckIn) {
        return { kind: "check-in" as const, checkIn: previousCheckIn, duplicate: true };
      }

      const modeResult = await tx.execute(sql`
        SELECT operating_mode FROM tenants WHERE id = ${tenantId} LIMIT 1
      `);
      const mode = rows<{ operating_mode: "loyalty" | "club" }>(modeResult)[0]
        ?.operating_mode;
      const eligible = await tx.execute(sql`
        SELECT ms.id
        FROM memberships ms
        JOIN plans p ON p.id = ms.plan_id AND p.tenant_id = ms.tenant_id
        WHERE ms.tenant_id = ${tenantId}
          AND ms.member_id = ${body.memberId}
          AND ms.status = 'active'
          AND ms.current_period_start <= now()
          AND ms.current_period_end > now()
          AND EXISTS (
            SELECT 1 FROM members m
            WHERE m.id = ms.member_id
              AND m.tenant_id = ms.tenant_id
              AND m.status = 'active'
          )
          AND (
            ${mode === "club"}
            AND p.program = 'club'
            AND ms.payment_source IN ('stripe', 'pos')
            OR
            ${mode === "loyalty"}
          )
        ORDER BY ms.current_period_end DESC
        LIMIT 1
      `);
      if (!rows(eligible)[0]) return { kind: "membership-not-eligible" as const };

      const inserted = await tx.execute(sql`
        INSERT INTO club_check_ins
          (tenant_id, event_id, member_id, staff_user_id)
        VALUES
          (${tenantId}, ${body.eventId}, ${body.memberId}, ${staffUserId})
        ON CONFLICT (tenant_id, event_id, member_id) DO NOTHING
        RETURNING id, event_id AS "eventId", member_id AS "memberId",
          checked_in_at AS "checkedInAt", staff_user_id AS "staffUserId"
      `);
      const newCheckIn = rows<Record<string, unknown>>(inserted)[0];
      if (newCheckIn) {
        return { kind: "check-in" as const, checkIn: newCheckIn, duplicate: false };
      }

      // Another request won the unique-key race. Return its persisted row.
      const concurrent = await tx.execute(sql`
        SELECT id, event_id AS "eventId", member_id AS "memberId",
          checked_in_at AS "checkedInAt", staff_user_id AS "staffUserId"
        FROM club_check_ins
        WHERE tenant_id = ${tenantId}
          AND event_id = ${body.eventId} AND member_id = ${body.memberId}
        LIMIT 1
      `);
      const concurrentCheckIn = rows<Record<string, unknown>>(concurrent)[0];
      if (!concurrentCheckIn) throw new Error("Concurrent check-in was not visible.");
      return {
        kind: "check-in" as const,
        checkIn: concurrentCheckIn,
        duplicate: true,
      };
    });

    if (outcome.kind === "event-not-found") {
      res.status(404).json({
        error: "EVENT_NOT_FOUND",
        message: "The event could not be found.",
      });
      return;
    }
    if (outcome.kind === "member-not-found") {
      res.status(404).json({
        error: "MEMBER_NOT_FOUND",
        message: "The member could not be found.",
      });
      return;
    }
    if (outcome.kind === "membership-not-eligible") {
      res.status(409).json({
        error: "MEMBERSHIP_NOT_ELIGIBLE",
        message: "An eligible active membership is required to check in.",
      });
      return;
    }
    res.json({ checkIn: outcome.checkIn, duplicate: outcome.duplicate });
  },
);

router.get(
  "/admin/club/attendance",
  requireStaff("manager"),
  requireClubMode,
  async (req: TenantRequest, res): Promise<void> => {
    const eventId = req.query.eventId;
    if (!isUuid(eventId)) {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: "A valid eventId query parameter is required.",
      });
      return;
    }
    const result = await db.execute(sql`
      SELECT
        ci.id,
        ci.event_id AS "eventId",
        e.title AS "eventTitle",
        ci.member_id AS "memberId",
        m.name AS "memberName",
        COALESCE(tier.name, 'Unknown') AS tier,
        COALESCE(
          CASE
            WHEN tier.status = 'active' AND tier.current_period_end <= now()
              THEN 'expired'
            ELSE tier.status::text
          END,
          'none'
        ) AS "membershipStatus",
        ci.checked_in_at AS "checkedInAt",
        ci.staff_user_id AS "staffUserId",
        staff.name AS "staffName"
      FROM club_check_ins ci
      JOIN events e ON e.id = ci.event_id AND e.tenant_id = ci.tenant_id
      JOIN members m ON m.id = ci.member_id AND m.tenant_id = ci.tenant_id
      LEFT JOIN LATERAL (
        SELECT p.name, ms.status, ms.current_period_end
        FROM memberships ms
        JOIN plans p ON p.id = ms.plan_id AND p.tenant_id = ms.tenant_id
        WHERE ms.tenant_id = ci.tenant_id AND ms.member_id = ci.member_id
        ORDER BY
          (p.program = 'club') DESC,
          (ms.status = 'active' AND ms.current_period_end > now()) DESC,
          ms.current_period_end DESC,
          ms.created_at DESC
        LIMIT 1
      ) tier ON true
      LEFT JOIN staff_users staff
        ON staff.id = ci.staff_user_id
        AND (staff.tenant_id = ci.tenant_id OR staff.role = 'platform_admin')
      WHERE ci.tenant_id = ${req.tenantId!} AND ci.event_id = ${eventId}
      ORDER BY ci.checked_in_at DESC
    `);
    const attendance = rows<Record<string, unknown>>(result);
    res.json({ attendance, total: attendance.length });
  },
);

async function clubPlanResponse(
  tenantId: string,
  includePlanActivationState = false,
) {
  const modeResult = await db.execute(sql`
    SELECT operating_mode, stripe_account_id, stripe_onboarding_complete
    FROM tenants WHERE id = ${tenantId} LIMIT 1
  `);
  const tenant = rows<{
    operating_mode: "loyalty" | "club";
    stripe_account_id: string | null;
    stripe_onboarding_complete: boolean;
  }>(modeResult)[0];
  if (!tenant) throw new Error("Tenant was not found.");

  const planResult = await db.execute(sql`
    SELECT id, name, description, price_cents AS "priceCents",
      billing_cadence AS "billingCadence", benefits,
      stripe_price_id AS "stripePriceId", active
    FROM plans
    WHERE tenant_id = ${tenantId} AND program = 'club' AND active = true
    ORDER BY sort_order, name
  `);
  const sourcePlans = rows<{
    id: string;
    name: string;
    description: string | null;
    priceCents: number;
    billingCadence: "monthly" | "annual";
    benefits: unknown;
    stripePriceId: string | null;
    active: boolean;
  }>(planResult);
  const plansList = sourcePlans.map((plan) => {
    const benefits = Array.isArray(plan.benefits)
      ? plan.benefits.flatMap((benefit) => {
          if (
            benefit &&
            typeof benefit === "object" &&
            "key" in benefit &&
            "label" in benefit &&
            typeof benefit.key === "string" &&
            typeof benefit.label === "string"
          ) {
            return [{ key: benefit.key, label: benefit.label }];
          }
          return [];
        })
      : [];
    const stripeConfigured = Boolean(
      tenant.stripe_account_id &&
        tenant.stripe_onboarding_complete &&
        plan.stripePriceId,
    );
    return {
      id: plan.id,
      name: plan.name,
      description: plan.description,
      priceCents: plan.priceCents,
      billingCadence: plan.billingCadence,
      benefits,
      ...(includePlanActivationState ? { active: plan.active } : {}),
      stripeConfigured,
    };
  });
  return {
    mode: tenant.operating_mode,
    plans: plansList,
    checkoutReady: plansList.some((plan) => plan.stripeConfigured),
  };
}

router.get(
  "/club/plans",
  requireMember,
  requireClubMode,
  async (req: AuthenticatedMemberRequest, res): Promise<void> => {
    res.json(await clubPlanResponse(req.tenantId!));
  },
);

router.get(
  "/admin/club/plans",
  requireStaff("manager"),
  requireClubMode,
  async (req: TenantRequest, res): Promise<void> => {
    res.json(await clubPlanResponse(req.tenantId!, true));
  },
);

router.post(
  "/admin/club/hammer-tiers",
  requireStaff("owner"),
  requireClubMode,
  async (req: TenantRequest, res): Promise<void> => {
    try {
      const result = await installHammerClubTiers(req.tenantId!);
      res.status(result.created ? 201 : 200).json({
        plans: result.plans.map((plan) => ({
          id: plan.id,
          name: plan.name,
          description: plan.description,
          priceCents: plan.priceCents,
          billingCadence: plan.billingCadence,
          benefits: plan.benefits.map(({ key, label }) => ({ key, label })),
        })),
        created: result.created,
      });
    } catch (error) {
      if (error instanceof ClubTierConflictError) {
        res.status(error.status).json({
          error: error.code,
          message: error.message,
        });
        return;
      }
      if (error instanceof ClubTierTenantScopeError) {
        res.status(error.status).json({
          error: error.code,
          message: error.message,
        });
        return;
      }
      req.log.error({ tenantId: req.tenantId }, "Hammer Head VIP plan install failed");
      res.status(500).json({
        error: "CLUB_PLAN_INSTALL_FAILED",
        message: "The club plan could not be installed.",
      });
    }
  },
);

router.get('/me/club/stamps', requireMember, async (req: AuthenticatedMemberRequest, res): Promise<void> => {
  res.set('Cache-Control', 'no-store');
  try {
    const result = await db.execute(sql`
      SELECT c.event_id AS "eventId", e.title AS "eventTitle", c.checked_in_at AS "checkedInAt"
      FROM club_check_ins c
      JOIN events e ON e.id = c.event_id AND e.tenant_id = c.tenant_id
      WHERE c.tenant_id = ${req.tenantId!} AND c.member_id = ${req.memberId}
      ORDER BY c.checked_in_at ASC, c.event_id ASC
    `);
    res.json({ goal: 6, stamps: rows(result) });
  } catch {
    res.status(503).json({ error: 'STAMPS_UNAVAILABLE', message: 'Your event stamps could not be loaded. Please retry.' });
  }
});

export default router;