import { createHash } from "node:crypto";
import { pool, type PoolClient } from "@workspace/db";
import { normalizeMemberPhone } from "../member-auth";
import { confirmLoyaltyAccount, connectedSeller, searchLoyaltyAccountsByPhone } from "./loyalty";
import { forgetPhoneBalanceSnapshots } from "./balance-store";
import { PILOT_ENVIRONMENT, pilotSellerBinding } from "./pilot";
import { squareJson, SquareError } from "./provider";

/**
 * In-app Square Loyalty enrollment for authorized pilot testers.
 *
 * - The phone is always the authenticated member's SMS-verified phone; the
 *   merchant, program and environment always come from the member's own
 *   restaurant connection. Nothing identifying is taken from the client.
 * - Every attempt searches the seller's program first. An existing account is
 *   linked as is (no points, rules or customer data change). A new account is
 *   created only after a complete, successful search finds no match.
 * - One durable operation row per restaurant/environment/member holds the
 *   Square idempotency identity, so retries from any device or instance reuse
 *   it. Postgres advisory locks serialize attempts for the same member and for
 *   the same seller phone; a concurrent attempt reports `pending`.
 * - Uncertain outcomes (timeouts, provider errors, a cashier enrolling the same
 *   phone at the register) stay `pending` and are resolved by the next search.
 * - Only program_id and the phone mapping are sent to Square. No marketing
 *   preference, customer profile or enrollment timestamp is set.
 */
const environment = PILOT_ENVIRONMENT;
export const ENROLLMENT_MAX_CREATE_ATTEMPTS = 5;
const PENDING_RETRY_SECONDS = 5;
const BUSY_RETRY_SECONDS = 2;

export type EnrollmentResult = {
  status: "linked" | "created" | "pending";
  outcome: "existing_account" | "new_account" | null;
  retryAfterSeconds: number | null;
};
export type EnrollmentView = {
  status: "not_started" | "pending" | "linked" | "created" | "ambiguous" | "failed";
  outcome: "existing_account" | "new_account" | null;
  updatedAt: string | null;
};

export class EnrollmentError extends Error {
  constructor(
    public code: "SQUARE_ACCOUNT_AMBIGUOUS" | "SQUARE_ENROLLMENT_CONFLICT" | "SQUARE_ENROLLMENT_FAILED" | "VERIFIED_PHONE_REQUIRED",
    public status: number,
    message: string,
  ) { super(message); }
}

type Row = Record<string, any>;
type Binding = { merchantId: string; generation: number; programId: string; phone: string };

const pending = (retryAfterSeconds = PENDING_RETRY_SECONDS): EnrollmentResult =>
  ({ status: "pending", outcome: null, retryAfterSeconds });
const done = (state: "linked" | "created"): EnrollmentResult =>
  ({ status: state, outcome: state === "created" ? "new_account" : "existing_account", retryAfterSeconds: null });

/** Square idempotency key; stable for one operation identity, at most 128 characters. */
export const enrollmentIdempotencyKey = (operationId: string) => `tenvo-sqle-${operationId}`;

async function tryLock(client: PoolClient, key: string) {
  return (await client.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked", [key])).rows[0].locked === true;
}
async function unlock(client: PoolClient, key: string) {
  await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [key]);
}

async function currentVerifiedPhone(client: PoolClient, tenantId: string, memberId: string) {
  const row = (await client.query(
    "SELECT phone,phone_verified_at,status FROM members WHERE id=$1 AND tenant_id=$2", [memberId, tenantId])).rows[0];
  if (!row || row.status !== "active" || !row.phone_verified_at) return null;
  return normalizeMemberPhone(row.phone ?? "") ?? null;
}

/** Prepares the member's operation row for this exact binding, resetting it if any part changed. */
async function prepareOperation(client: PoolClient, tenantId: string, memberId: string, b: Binding): Promise<Row> {
  // Rows left by another member who no longer holds this verified phone, or by a
  // restaurant no longer connected to this merchant, cannot block this member.
  await client.query(
    `DELETE FROM square_loyalty_enrollments e
      WHERE e.environment=$1 AND e.merchant_id=$2 AND e.phone=$3
        AND NOT (e.tenant_id=$4 AND e.member_id=$5)
        AND (NOT EXISTS (SELECT 1 FROM members m WHERE m.id=e.member_id AND m.tenant_id=e.tenant_id
                           AND m.status='active' AND m.phone_verified_at IS NOT NULL AND m.phone=e.phone)
             OR NOT EXISTS (SELECT 1 FROM tenant_square_connections c WHERE c.tenant_id=e.tenant_id
                           AND c.environment=e.environment AND c.merchant_id=e.merchant_id AND c.status<>'disconnected'))`,
    [environment, b.merchantId, b.phone, tenantId, memberId]);
  try {
    const existing = (await client.query(
      "SELECT * FROM square_loyalty_enrollments WHERE tenant_id=$1 AND environment=$2 AND member_id=$3",
      [tenantId, environment, memberId])).rows[0];
    if (!existing) {
      return (await client.query(
        `INSERT INTO square_loyalty_enrollments(tenant_id,environment,member_id,merchant_id,program_id,phone)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
        [tenantId, environment, memberId, b.merchantId, b.programId, b.phone])).rows[0];
    }
    if (existing.merchant_id === b.merchantId && existing.program_id === b.programId && existing.phone === b.phone)
      return existing;
    // New merchant, program or verified phone: a new operation identity, never the old key.
    return (await client.query(
      `UPDATE square_loyalty_enrollments SET merchant_id=$4,program_id=$5,phone=$6,operation_id=gen_random_uuid(),
          state='searching',loyalty_account_id=NULL,create_attempts=0,last_error=NULL,confirmed_at=now(),
          updated_at=now(),completed_at=NULL
        WHERE tenant_id=$1 AND environment=$2 AND member_id=$3 RETURNING *`,
      [tenantId, environment, memberId, b.merchantId, b.programId, b.phone])).rows[0];
  } catch (error) {
    if ((error as { code?: string })?.code === "23505")
      throw new EnrollmentError("SQUARE_ENROLLMENT_CONFLICT", 409,
        "This phone number is already linked to another member at this restaurant. Ask restaurant staff for help.");
    throw error;
  }
}

async function setState(client: PoolClient, row: Row, state: string, accountId: string | null, lastError: string | null = null) {
  try {
    return (await client.query(
      `UPDATE square_loyalty_enrollments SET state=$4,loyalty_account_id=$5,last_error=$6,updated_at=now(),
          completed_at=CASE WHEN $4 IN ('linked','created') THEN now() ELSE NULL END
        WHERE tenant_id=$1 AND environment=$2 AND member_id=$3 AND operation_id=$7 RETURNING *`,
      [row.tenant_id, environment, row.member_id, state, accountId, lastError, row.operation_id])).rows[0];
  } catch (error) {
    if ((error as { code?: string })?.code === "23505")
      throw new EnrollmentError("SQUARE_ENROLLMENT_CONFLICT", 409,
        "This Square Loyalty account is already linked to another member at this restaurant. Ask restaurant staff for help.");
    throw error;
  }
}

/** Links the single confirmed account; keeps `created` only for the account this operation created. */
async function linkConfirmed(client: PoolClient, row: Row, accountId: string): Promise<EnrollmentResult> {
  const state = row.state === "created" && row.loyalty_account_id === accountId ? "created" : "linked";
  await setState(client, row, state, accountId);
  return done(state);
}

function isTransient(error: unknown) {
  return error instanceof SquareError && (error.reason === "provider" || error.reason === "not_found" || error.reason === "conflict");
}

export async function enrollMemberInSquareLoyalty(tenantId: string, memberId: string, verifiedPhone: string): Promise<EnrollmentResult> {
  const phone = normalizeMemberPhone(verifiedPhone);
  if (!phone) throw new EnrollmentError("VERIFIED_PHONE_REQUIRED", 409, "Verify your phone number before joining Square Loyalty.");
  const seller = await pilotSellerBinding(tenantId);
  if (!seller) throw new SquareError("authorization");

  const client = await pool.connect();
  const memberKey = `square-enroll:${environment}:${tenantId}:${memberId}`;
  const phoneKey = `square-enroll-phone:${environment}:${seller.merchantId}:${phone}`;
  const held: string[] = [];
  try {
    for (const key of [memberKey, phoneKey]) {
      if (!(await tryLock(client, key))) return pending(BUSY_RETRY_SECONDS);
      held.push(key);
    }
    // Verifies the token, merchant, active program and selected locations live.
    const s = await connectedSeller(tenantId, environment, seller);
    const binding: Binding = { merchantId: s.merchantId, generation: s.generation, programId: s.programId, phone };
    let row = await prepareOperation(client, tenantId, memberId, binding);
    const wasCreating = row.state === "creating";

    const resolveBySearch = async (): Promise<EnrollmentResult | "none"> => {
      const search = await searchLoyaltyAccountsByPhone(s.config, s.token, s.programId, phone);
      if (search.matches.length > 1) {
        await setState(client, row, "ambiguous", null);
        throw new EnrollmentError("SQUARE_ACCOUNT_AMBIGUOUS", 409,
          `More than one Square Loyalty account uses your phone number ending in ${phone.slice(-4)}. Ask restaurant staff to fix this in Square.`);
      }
      if (search.matches.length === 1) {
        const account = await confirmLoyaltyAccount(s.config, s.token, search.matches[0].id, s.programId, phone);
        return linkConfirmed(client, row, account.id);
      }
      // Only a complete, successful search proves there is no account.
      if (!search.complete) throw new SquareError("provider");
      return "none";
    };

    let found: EnrollmentResult | "none";
    try {
      found = await resolveBySearch();
    } catch (error) {
      // A previous create may have reached Square; never report failure while uncertain.
      if (wasCreating && (isTransient(error) || (error instanceof SquareError && error.reason === "rate_limited")))
        return pending(error instanceof SquareError && error.retryAfterSeconds ? error.retryAfterSeconds : PENDING_RETRY_SECONDS);
      throw error;
    }
    if (found !== "none") return found;

    if (!s.verified.permissions.includes("LOYALTY_WRITE")) throw new SquareError("permissions");
    if (row.create_attempts >= ENROLLMENT_MAX_CREATE_ATTEMPTS) {
      await setState(client, row, "failed", null, "create_attempts_exhausted");
      throw new EnrollmentError("SQUARE_ENROLLMENT_FAILED", 503,
        "Square Loyalty could not be set up from the app. Give your phone number at the register to join.");
    }
    // Re-check, immediately before the only write, that nothing changed under us.
    const [phoneNow, sellerNow] = await Promise.all([currentVerifiedPhone(client, tenantId, memberId), pilotSellerBinding(tenantId)]);
    if (phoneNow !== phone) throw new EnrollmentError("VERIFIED_PHONE_REQUIRED", 409, "Your verified phone number changed. Try again.");
    if (!sellerNow || sellerNow.merchantId !== s.merchantId || sellerNow.generation !== s.generation)
      throw new SquareError("authorization");

    row = (await client.query(
      `UPDATE square_loyalty_enrollments SET state='creating',create_attempts=create_attempts+1,loyalty_account_id=NULL,
          last_error=NULL,updated_at=now()
        WHERE tenant_id=$1 AND environment=$2 AND member_id=$3 AND operation_id=$4 RETURNING *`,
      [tenantId, environment, memberId, row.operation_id])).rows[0];
    if (!row) return pending(BUSY_RETRY_SECONDS);

    let created: Row;
    let mismatched = false;
    try {
      const response = await squareJson(s.config, "/v2/loyalty/accounts", s.token, {
        loyalty_account: { program_id: s.programId, mapping: { phone_number: phone } },
        idempotency_key: enrollmentIdempotencyKey(row.operation_id),
      });
      created = response?.loyalty_account;
      if (!created || typeof created.id !== "string" || !created.id || created.id.length > 191
        || created.program_id !== s.programId || created.mapping?.phone_number !== phone) {
        // Square answered for a different program or phone: record nothing as linked.
        mismatched = true;
        await setState(client, row, "creating", null, "mismatched_response");
        throw new SquareError("provider");
      }
    } catch (error) {
      // A mismatched answer is rejected outright; the next attempt starts with a fresh search.
      if (mismatched) throw error;
      if (error instanceof SquareError && error.reason === "rate_limited") {
        await setState(client, row, "creating", null, "rate_limited");
        return pending(error.retryAfterSeconds ?? PENDING_RETRY_SECONDS);
      }
      if (!isTransient(error)) throw error;
      // Timeout, provider failure or "phone already enrolled" (e.g. a cashier at the
      // register): look again; link only a single confirmed match.
      await setState(client, row, "creating", null, "uncertain_create");
      try {
        const retry = await resolveBySearch();
        if (retry !== "none") return retry;
      } catch (searchError) {
        if (searchError instanceof EnrollmentError) throw searchError;
        if (searchError instanceof SquareError && searchError.reason === "rate_limited")
          return pending(searchError.retryAfterSeconds ?? PENDING_RETRY_SECONDS);
        if (!isTransient(searchError)) throw searchError;
      }
      return pending();
    }
    await setState(client, row, "created", created.id);
    return done("created");
  } finally {
    for (const key of held.reverse()) await unlock(client, key).catch(() => undefined);
    client.release();
    await forgetPhoneBalanceSnapshots(environment, tenantId, phone).catch(() => undefined);
  }
}

/** Current enrollment state from Tenvo's records only (no Square call). */
export async function memberEnrollmentView(tenantId: string, memberId: string, verifiedPhone: string | null): Promise<EnrollmentView> {
  const [row, seller] = await Promise.all([
    pool.query("SELECT * FROM square_loyalty_enrollments WHERE tenant_id=$1 AND environment=$2 AND member_id=$3",
      [tenantId, environment, memberId]).then((r) => r.rows[0]),
    pilotSellerBinding(tenantId),
  ]);
  const phone = verifiedPhone ? normalizeMemberPhone(verifiedPhone) ?? null : null;
  // A row for another merchant or another phone describes nothing current.
  if (!row || !seller || !phone || row.merchant_id !== seller.merchantId || row.phone !== phone)
    return { status: "not_started", outcome: null, updatedAt: null };
  const status = row.state === "searching" || row.state === "creating" ? "pending" : row.state;
  return {
    status,
    outcome: status === "created" ? "new_account" : status === "linked" ? "existing_account" : null,
    updatedAt: row.updated_at?.toISOString?.() ?? null,
  };
}

/** Digest used to bind live-update channels to the phone the account was matched by. */
export const phoneDigest = (tenantId: string, phone: string) =>
  createHash("sha256").update(`square-loyalty-phone:${environment}:${tenantId}:${phone}`).digest("base64url").slice(0, 22);
