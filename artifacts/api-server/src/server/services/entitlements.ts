import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { assertLoyaltyMode } from "./tenant-mode";

type Executor = Pick<typeof db, "execute">;

type Benefit = {
  key: string;
  type?: string;
  label?: string;
  quantity?: number;
  period?: string;
  windowCap?: number;
  windowPeriod?: string;
};

type Balance = {
  remaining: number;
  windowRemaining?: number;
  windowStart?: string;
  windowEnd?: string;
};

type MembershipPlanRow = {
  membership_id: string;
  member_id: string;
  status: string;
  current_period_start: Date | string;
  current_period_end: Date | string;
  benefits: Benefit[] | string;
  entitlement_id: string | null;
  balances: Record<string, Balance> | string | null;
  program: "loyalty" | "club";
};

export type RedeemInput = {
  membershipId: string;
  benefitKey: string;
  quantity: number;
  locationId: string;
  staffUserId?: string | null;
  deviceLabel?: string | null;
  idempotencyKey: string;
  occurredAt?: Date;
  note?: string | null;
  source?: "scan" | "manual" | "offline_sync";
};

export type RedeemResult =
  | { ok: true; redemption: Record<string, unknown> }
  | { ok: false; reason: "no_balance" | "window_cap" | "not_on_plan" | "membership_inactive" };

function rows<T>(result: { rows: unknown[] }): T[] {
  return result.rows as T[];
}

function json<T>(value: T | string | null): T {
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
}

function date(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function countable(benefit: Benefit): benefit is Benefit & { quantity: number } {
  return typeof benefit.quantity === "number" && benefit.quantity >= 0 &&
    (benefit.type === undefined || benefit.type === "countable");
}

function addPeriod(start: Date, period: string | undefined): Date {
  const end = new Date(start);
  switch (period) {
    case "week":
    case "weekly":
      end.setUTCDate(end.getUTCDate() + 7);
      break;
    case "year":
    case "annual":
      end.setUTCFullYear(end.getUTCFullYear() + 1);
      break;
    default:
      end.setUTCMonth(end.getUTCMonth() + 1);
  }
  return end;
}

function balancesFor(benefits: Benefit[], start: Date): Record<string, Balance> {
  return Object.fromEntries(
    benefits.filter(countable).map((benefit) => {
      const balance: Balance = { remaining: benefit.quantity };
      if (typeof benefit.windowCap === "number") {
        balance.windowRemaining = benefit.windowCap;
        balance.windowStart = start.toISOString();
        balance.windowEnd = addPeriod(start, benefit.windowPeriod).toISOString();
      }
      return [benefit.key, balance];
    }),
  );
}

async function lockedMembership(
  tx: Executor,
  tenantId: string,
  membershipId: string,
): Promise<MembershipPlanRow | undefined> {
  const result = await tx.execute(sql`
    SELECT m.id AS membership_id, m.member_id, m.status, m.current_period_start,
           m.current_period_end, p.benefits, p.program
    FROM memberships m
    JOIN plans p ON p.id = m.plan_id AND p.tenant_id = m.tenant_id
    WHERE m.id = ${membershipId} AND m.tenant_id = ${tenantId}
    LIMIT 1
    FOR UPDATE OF m
  `);
  const membership = rows<MembershipPlanRow>(result)[0];
  if (!membership) return undefined;
  const entitlement = await tx.execute(sql`
    SELECT id, balances FROM entitlements
    WHERE membership_id = ${membershipId} AND tenant_id = ${tenantId}
      AND period_start = ${membership.current_period_start}
      AND period_end = ${membership.current_period_end}
    LIMIT 1
    FOR UPDATE
  `);
  const current = rows<{ id: string; balances: Record<string, Balance> | string }>(entitlement)[0];
  return {
    ...membership,
    entitlement_id: current?.id ?? null,
    balances: current?.balances ?? null,
  };
}

/** Creates the current-period balance snapshot from the membership plan. */
export async function issueEntitlement(
  tx: Executor,
  tenantId: string,
  membershipId: string,
): Promise<Record<string, unknown>> {
  const membership = await lockedMembership(tx, tenantId, membershipId);
  if (!membership) throw new Error("Membership not found for entitlement issuance");
  if (membership.program !== "loyalty") throw new Error("Club plans do not issue redeemable entitlements");
  if (membership.entitlement_id && membership.balances) {
    const found = await tx.execute(sql`SELECT * FROM entitlements WHERE id = ${membership.entitlement_id}`);
    return rows<Record<string, unknown>>(found)[0]!;
  }
  const benefits = json<Benefit[]>(membership.benefits);
  const periodStart = date(membership.current_period_start);
  const created = await tx.execute(sql`
    INSERT INTO entitlements (tenant_id, membership_id, period_start, period_end, balances)
    VALUES (
      ${tenantId}, ${membershipId}, ${periodStart},
      ${date(membership.current_period_end)}, ${JSON.stringify(balancesFor(benefits, periodStart))}::jsonb
    )
    RETURNING *
  `);
  return rows<Record<string, unknown>>(created)[0]!;
}

export async function redeem(tenantId: string, input: RedeemInput): Promise<RedeemResult> {
  await assertLoyaltyMode(tenantId);
  return db.transaction(async (tx) => {
    // Membership locks serialize balances; this separate lock also makes a tenant-wide
    // idempotency key safe when the same key is accidentally sent for two memberships.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:${input.idempotencyKey}`}))`);
    const existing = await tx.execute(sql`
      SELECT * FROM redemptions
      WHERE tenant_id = ${tenantId} AND idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    const existingRedemption = rows<Record<string, unknown>>(existing)[0];
    if (existingRedemption) return { ok: true, redemption: existingRedemption };

    const membership = await lockedMembership(tx, tenantId, input.membershipId);
    if (!membership || membership.status !== "active" || membership.program !== "loyalty") {
      return { ok: false, reason: "membership_inactive" };
    }

    const benefits = json<Benefit[]>(membership.benefits);
    const benefit = benefits.find((candidate) => candidate.key === input.benefitKey);
    if (!benefit || !countable(benefit)) return { ok: false, reason: "not_on_plan" };

    const issuedEntitlement = membership.entitlement_id
      ? undefined
      : await issueEntitlement(tx, tenantId, input.membershipId);
    const entitlementId = membership.entitlement_id ??
      (issuedEntitlement as { id: string }).id;
    const currentBalances = membership.balances
      ? json<Record<string, Balance>>(membership.balances)
      : balancesFor(benefits, date(membership.current_period_start));
    const balance = currentBalances[benefit.key];
    if (!balance || balance.remaining < input.quantity) return { ok: false, reason: "no_balance" };

    const occurredAt = input.occurredAt ?? new Date();
    if (typeof benefit.windowCap === "number") {
      const windowEnd = balance.windowEnd ? new Date(balance.windowEnd) : addPeriod(occurredAt, benefit.windowPeriod);
      if (windowEnd <= occurredAt) {
        balance.windowRemaining = benefit.windowCap;
        balance.windowStart = occurredAt.toISOString();
        balance.windowEnd = addPeriod(occurredAt, benefit.windowPeriod).toISOString();
      }
      if ((balance.windowRemaining ?? benefit.windowCap) < input.quantity) {
        return { ok: false, reason: "window_cap" };
      }
      balance.windowRemaining = (balance.windowRemaining ?? benefit.windowCap) - input.quantity;
    }
    balance.remaining -= input.quantity;

    await tx.execute(sql`
      UPDATE entitlements
      SET balances = ${JSON.stringify(currentBalances)}::jsonb, version = version + 1
      WHERE id = ${entitlementId} AND tenant_id = ${tenantId}
    `);
    const inserted = await tx.execute(sql`
      INSERT INTO redemptions (
        tenant_id, membership_id, member_id, location_id, benefit_key, quantity,
        redeemed_at, staff_user_id, device_label, idempotency_key, note, source
      ) VALUES (
        ${tenantId}, ${input.membershipId}, ${membership.member_id}, ${input.locationId},
        ${input.benefitKey}, ${input.quantity}, ${occurredAt}, ${input.staffUserId ?? null},
        ${input.deviceLabel ?? null}, ${input.idempotencyKey}, ${input.note ?? null},
        ${input.source ?? "manual"}
      ) RETURNING *
    `);
    const redemption = rows<Record<string, unknown>>(inserted)[0]!;
    // Keep the audit entry in the redemption transaction.  The idempotency
    // advisory lock means a replay observes the existing redemption above and
    // cannot create a second audit row.
    await tx.execute(sql`
      INSERT INTO admin_audit_logs
        (tenant_id, staff_user_id, action, entity_type, entity_id, details)
      VALUES (
        ${tenantId}, ${input.staffUserId ?? null}, 'redemption.completed',
        'redemption', ${redemption.id}::uuid,
        ${JSON.stringify({
          tenantId,
          memberId: membership.member_id,
          membershipId: input.membershipId,
          locationId: input.locationId,
          benefitKey: input.benefitKey,
          quantity: input.quantity,
          source: input.source ?? "manual",
          idempotencyKey: input.idempotencyKey,
        })}::jsonb
      )
    `);
    return { ok: true, redemption };
  });
}

export async function rollPeriod(
  tenantId: string,
  membershipId: string,
  newStart: Date,
  newEnd: Date,
  executor?: Executor,
): Promise<Record<string, unknown>> {
  const run = async (tx: Executor) => {
    await tx.execute(sql`
      UPDATE memberships
      SET current_period_start = ${newStart}, current_period_end = ${newEnd},
          next_billing_date = ${newEnd}, status = 'active',
          consecutive_periods = consecutive_periods + 1, updated_at = now()
      WHERE id = ${membershipId} AND tenant_id = ${tenantId}
    `);
    return issueEntitlement(tx, tenantId, membershipId);
  };
  return executor ? run(executor) : db.transaction(run);
}