import { pool } from "@workspace/db";
import { normalizeMemberPhone } from "../member-auth";
import { squareWebhookStatus } from "./webhooks";

/**
 * Live Square Loyalty pilot eligibility.
 *
 * The pilot is per restaurant, production only, disabled by default and has an
 * empty tester list until an owner or a platform administrator with that
 * restaurant selected adds members. Eligibility never calls Square; it is
 * derived from the authenticated member session and Tenvo's own records.
 */
export const PILOT_ENVIRONMENT = "production" as const;
export const PILOT_MAX_TESTERS = 50;

export type PilotEligibilityStatus =
  | "eligible"
  | "not_enabled"
  | "member_inactive"
  | "phone_verification_required"
  | "square_unavailable";

export type PilotGuidance = {
  title: string;
  earn: string;
  redeem: string;
  inApp: string;
  timing: string;
};

export type PilotEligibility = {
  eligible: boolean;
  status: PilotEligibilityStatus;
  environment: typeof PILOT_ENVIRONMENT;
  restaurantName: string | null;
  phoneLastFour: string | null;
  message: string | null;
  guidance: PilotGuidance | null;
};

type PilotMember = { id: string; status: string; phone: string | null; phoneVerifiedAt: Date | string | null };

export function memberGuidance(restaurantName: string, phoneLastFour: string): PilotGuidance {
  return {
    title: `Square Loyalty at ${restaurantName}`,
    earn: `Give the cashier your phone number ending in ${phoneLastFour} before you pay. Square adds your points to that number.`,
    redeem: "When a reward shows as available, ask the cashier to apply it at checkout. Square applies eligible rewards at the register.",
    inApp: "This app shows your Square balance, reward tiers and recent activity. Points cannot be earned or redeemed in the app.",
    timing: "New points and redeemed rewards can take a few minutes to appear here.",
  };
}

const MESSAGES: Record<Exclude<PilotEligibilityStatus, "eligible">, string> = {
  not_enabled: "Square Loyalty in the app is not available for your account yet.",
  member_inactive: "This member account cannot access Square Loyalty.",
  phone_verification_required: "Verify the phone number you give at the register to see your Square Loyalty balance.",
  square_unavailable: "Square Loyalty is temporarily unavailable for this restaurant. Try again later.",
};

function connectionReady(row: Record<string, any> | undefined): boolean {
  if (!row || row.status !== "connected" || !row.merchant_id) return false;
  const permissions: unknown[] = Array.isArray(row.permissions) ? row.permissions : [];
  const selected: unknown[] = Array.isArray(row.selected_location_ids) ? row.selected_location_ids : [];
  return permissions.includes("LOYALTY_READ") && selected.length > 0
    && ["available", "inactive"].includes(row.loyalty_status);
}

export async function memberPilotEligibility(tenantId: string, member: PilotMember): Promise<PilotEligibility> {
  const row = (await pool.query(
    `SELECT t.name AS restaurant_name,
            COALESCE(p.enabled,false) AS enabled,
            EXISTS(SELECT 1 FROM square_loyalty_pilot_members pm
                     JOIN members m ON m.id=pm.member_id AND m.tenant_id=pm.tenant_id
                    WHERE pm.tenant_id=t.id AND pm.member_id=$2) AS listed,
            c.status,c.merchant_id,c.permissions,c.selected_location_ids,c.loyalty->>'status' AS loyalty_status
       FROM tenants t
       LEFT JOIN square_loyalty_pilots p ON p.tenant_id=t.id
       LEFT JOIN tenant_square_connections c ON c.tenant_id=t.id AND c.environment=$3
      WHERE t.id=$1`,
    [tenantId, member.id, PILOT_ENVIRONMENT],
  )).rows[0];
  const phone = member.phoneVerifiedAt && member.phone ? normalizeMemberPhone(member.phone) ?? null : null;
  const phoneLastFour = phone ? phone.slice(-4) : null;
  const restaurantName: string | null = row?.restaurant_name ?? null;
  const result = (status: PilotEligibilityStatus): PilotEligibility => ({
    eligible: status === "eligible",
    status,
    environment: PILOT_ENVIRONMENT,
    restaurantName,
    // Only reveal a phone suffix once the member is actually in the pilot.
    phoneLastFour: status === "not_enabled" ? null : phoneLastFour,
    message: status === "eligible" ? null : MESSAGES[status],
    guidance: status === "eligible" && phoneLastFour
      ? memberGuidance(restaurantName ?? "this restaurant", phoneLastFour) : null,
  });
  if (!row || !row.enabled || !row.listed) return result("not_enabled");
  if (member.status !== "active") return result("member_inactive");
  if (!phone) return result("phone_verification_required");
  if (!connectionReady(row)) return result("square_unavailable");
  return result("eligible");
}

/**
 * Cheap re-check used while a member update stream stays open. With a binding,
 * the stream also closes when the member's verified phone changes or the
 * restaurant's Square connection moves to another merchant.
 */
export async function memberStillInPilot(
  tenantId: string,
  memberId: string,
  binding?: { merchantId: string; phone: string },
): Promise<boolean> {
  const result = await pool.query(
    `SELECT m.phone,c.merchant_id FROM square_loyalty_pilots p
       JOIN square_loyalty_pilot_members pm ON pm.tenant_id=p.tenant_id AND pm.member_id=$2
       JOIN members m ON m.id=pm.member_id AND m.tenant_id=p.tenant_id
                     AND m.status='active' AND m.phone_verified_at IS NOT NULL
       JOIN tenant_square_connections c ON c.tenant_id=p.tenant_id AND c.environment=$3 AND c.status='connected'
      WHERE p.tenant_id=$1 AND p.enabled=true`,
    [tenantId, memberId, PILOT_ENVIRONMENT],
  );
  const row = result.rows[0];
  if (!row) return false;
  if (!binding) return true;
  return row.merchant_id === binding.merchantId && normalizeMemberPhone(row.phone ?? "") === binding.phone;
}

/** The restaurant's currently connected pilot seller, read from Tenvo's records only. */
export async function pilotSellerBinding(tenantId: string): Promise<{ merchantId: string; generation: number } | null> {
  const row = (await pool.query(
    `SELECT merchant_id,generation FROM tenant_square_connections
      WHERE tenant_id=$1 AND environment=$2 AND status='connected' AND merchant_id IS NOT NULL`,
    [tenantId, PILOT_ENVIRONMENT],
  )).rows[0];
  return row ? { merchantId: row.merchant_id, generation: Number(row.generation) } : null;
}

export class PilotError extends Error {
  constructor(public code: "MEMBER_NOT_FOUND" | "PILOT_TESTER_LIMIT", public status: number, message: string) {
    super(message);
  }
}

export async function pilotState(tenantId: string) {
  const [pilot, testers, connection, webhook] = await Promise.all([
    pool.query(
      `SELECT p.enabled,p.updated_at,s.name AS updated_by_name
         FROM square_loyalty_pilots p LEFT JOIN staff_users s ON s.id=p.updated_by
        WHERE p.tenant_id=$1`, [tenantId]),
    pool.query(
      `SELECT m.id,m.name,m.phone,m.phone_verified_at,m.status,pm.created_at
         FROM square_loyalty_pilot_members pm
         JOIN members m ON m.id=pm.member_id AND m.tenant_id=pm.tenant_id
        WHERE pm.tenant_id=$1
        ORDER BY pm.created_at ASC,m.id ASC`, [tenantId]),
    pool.query(
      `SELECT status,merchant_id,permissions,selected_location_ids,loyalty->>'status' AS loyalty_status,last_checked_at
         FROM tenant_square_connections WHERE tenant_id=$1 AND environment=$2`, [tenantId, PILOT_ENVIRONMENT]),
    squareWebhookStatus(tenantId, PILOT_ENVIRONMENT),
  ]);
  const enabled = pilot.rows[0]?.enabled === true;
  const c = connection.rows[0];
  const ready = connectionReady(c);
  return {
    environment: PILOT_ENVIRONMENT,
    enabled,
    updatedAt: pilot.rows[0]?.updated_at?.toISOString?.() ?? null,
    updatedByName: pilot.rows[0]?.updated_by_name ?? null,
    maxTesters: PILOT_MAX_TESTERS,
    readiness: {
      squareConnected: c?.status === "connected",
      loyaltyReadGranted: Array.isArray(c?.permissions) && c.permissions.includes("LOYALTY_READ"),
      locationSelected: Array.isArray(c?.selected_location_ids) && c.selected_location_ids.length > 0,
      programStatus: c?.loyalty_status ?? "not_checked",
      lastStatusCheckAt: c?.last_checked_at?.toISOString?.() ?? null,
      webhookStatus: webhook.status,
      lastWebhookAt: webhook.lastReceivedAt,
      ready,
    },
    testers: testers.rows.map((m) => {
      const phone = m.phone_verified_at && m.phone ? normalizeMemberPhone(m.phone) ?? null : null;
      const status: PilotEligibilityStatus = !enabled ? "not_enabled"
        : m.status !== "active" ? "member_inactive"
          : !phone ? "phone_verification_required"
            : !ready ? "square_unavailable" : "eligible";
      return {
        memberId: m.id as string,
        name: m.name as string,
        phoneLastFour: phone ? phone.slice(-4) : null,
        phoneVerified: !!phone,
        memberStatus: m.status as string,
        addedAt: m.created_at?.toISOString?.() ?? null,
        eligibility: status,
      };
    }),
  };
}

export async function setPilotEnabled(tenantId: string, staffUserId: string, enabled: boolean) {
  await pool.query(
    `INSERT INTO square_loyalty_pilots(tenant_id,enabled,updated_by,updated_at) VALUES($1,$2,$3,now())
     ON CONFLICT(tenant_id) DO UPDATE SET enabled=EXCLUDED.enabled,updated_by=EXCLUDED.updated_by,updated_at=now()`,
    [tenantId, enabled, staffUserId],
  );
}

export async function addPilotTester(tenantId: string, staffUserId: string, memberId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize tester-list changes per restaurant so the limit holds under concurrency.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('square_loyalty_pilot:' || $1))", [tenantId]);
    const member = await client.query("SELECT id FROM members WHERE id=$1 AND tenant_id=$2", [memberId, tenantId]);
    if (!member.rowCount)
      throw new PilotError("MEMBER_NOT_FOUND", 404, "This member is not available in the current restaurant workspace.");
    const count = await client.query("SELECT count(*)::int AS n FROM square_loyalty_pilot_members WHERE tenant_id=$1", [tenantId]);
    const exists = await client.query(
      "SELECT 1 FROM square_loyalty_pilot_members WHERE tenant_id=$1 AND member_id=$2", [tenantId, memberId]);
    if (!exists.rowCount && count.rows[0].n >= PILOT_MAX_TESTERS)
      throw new PilotError("PILOT_TESTER_LIMIT", 409, `The pilot is limited to ${PILOT_MAX_TESTERS} testers.`);
    await client.query(
      `INSERT INTO square_loyalty_pilot_members(tenant_id,member_id,added_by) VALUES($1,$2,$3)
       ON CONFLICT(tenant_id,member_id) DO NOTHING`, [tenantId, memberId, staffUserId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function removePilotTester(tenantId: string, memberId: string) {
  await pool.query("DELETE FROM square_loyalty_pilot_members WHERE tenant_id=$1 AND member_id=$2", [tenantId, memberId]);
}
