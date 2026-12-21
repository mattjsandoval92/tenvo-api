// One intake for purchases from any point of sale. A POS connection (Clover today, Toast and others once
// partner access arrives) turns its own payload into a PosPurchase and calls recordPosPurchase; voids and
// refunds call voidPosPurchase. Points use the same ledger as Shift4 and staff adjustments
// (shift4_ledgers, 100 units = 1 point, 1 point per eligible dollar), so a member has one balance.
//
// Safe to repeat: each purchase is stored once per business, POS and the POS's own id, so a retried
// webhook never earns twice. Customer phone and email are used only to find the member and are not stored.
import { pool, type PoolClient } from "@workspace/db";
import { normalizeMemberPhone } from "../member-auth";
import { hasModule } from "../tenant-modules";
import { queueWalletSync } from "../wallet/passes";

/** Points of sale a business can name. Only some have a live connection; see POS_CONNECTABLE. */
export const POS_PROVIDERS = ["manual", "square", "shift4", "clover", "toast", "arryved", "lightspeed", "spoton", "other"] as const;
export type PosProvider = (typeof POS_PROVIDERS)[number];
export const isPosProvider = (v: unknown): v is PosProvider => typeof v === "string" && (POS_PROVIDERS as readonly string[]).includes(v);

export interface PosPurchase {
  tenantId: string;
  provider: string;
  /** The POS's own id for the sale (order or payment id). */
  externalId: string;
  amountCents: number;
  /** The part that earns points (for example without tax and tip). Defaults to amountCents. */
  eligibleCents?: number;
  currency?: string;
  occurredAt: Date;
  customer?: { memberId?: string | null; phone?: string | null; email?: string | null };
}

export type PurchaseOutcome = {
  id: string;
  status: "applied" | "unmatched" | "no_points" | "voided";
  memberId: string | null;
  points: number;
  duplicate: boolean;
};

const emptyState = { version: 1, balances: [] as [string, number][], offers: [], purchases: [] };
const MAX_CENTS = 10_000_000; // $100,000 a sale

export class PosPurchaseError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function checkPurchase(p: PosPurchase) {
  const eligible = p.eligibleCents ?? p.amountCents;
  if (!p.tenantId || typeof p.provider !== "string" || !/^[a-z0-9-]{2,30}$/.test(p.provider)) throw new PosPurchaseError("INVALID_PROVIDER", "Unknown point of sale.");
  if (typeof p.externalId !== "string" || !p.externalId.trim() || p.externalId.length > 200) throw new PosPurchaseError("INVALID_ID", "Each purchase needs the POS's own id.");
  if (!Number.isSafeInteger(p.amountCents) || p.amountCents < 0 || p.amountCents > MAX_CENTS) throw new PosPurchaseError("INVALID_AMOUNT", "The purchase amount is out of range.");
  if (!Number.isSafeInteger(eligible) || eligible < 0 || eligible > p.amountCents) throw new PosPurchaseError("INVALID_AMOUNT", "The amount that earns points is out of range.");
  if (!(p.occurredAt instanceof Date) || Number.isNaN(p.occurredAt.getTime())) throw new PosPurchaseError("INVALID_DATE", "The purchase date is missing.");
  return eligible;
}

/** Finds the member by id, verified phone, then sign-in email, within this business only. */
async function findMember(client: PoolClient, tenantId: string, customer: PosPurchase["customer"]): Promise<string | null> {
  if (!customer) return null;
  if (customer.memberId) {
    const r = await client.query("SELECT id FROM members WHERE id::text=$1 AND tenant_id=$2 AND status='active'", [customer.memberId, tenantId]);
    if (r.rows[0]) return r.rows[0].id;
  }
  const phone = normalizeMemberPhone(customer.phone ?? undefined);
  if (phone) {
    const r = await client.query(
      "SELECT id FROM members WHERE tenant_id=$1 AND phone=$2 AND phone_verified_at IS NOT NULL AND status='active' LIMIT 2", [tenantId, phone]);
    if (r.rows.length === 1) return r.rows[0].id;
  }
  const email = typeof customer.email === "string" ? customer.email.trim().toLowerCase() : "";
  if (email && email.length <= 254 && email.includes("@")) {
    const r = await client.query("SELECT id FROM members WHERE tenant_id=$1 AND lower(email)=$2 AND status='active' LIMIT 2", [tenantId, email]);
    if (r.rows.length === 1) return r.rows[0].id;
  }
  return null;
}

/** Changes a member's balance in the shared ledger by `units` (may be negative). Returns the change made. */
async function changeBalance(client: PoolClient, tenantId: string, memberId: string, units: number, floorAtZero: boolean): Promise<number> {
  await client.query("INSERT INTO shift4_ledgers(tenant_id,state) VALUES($1,$2) ON CONFLICT DO NOTHING", [tenantId, emptyState]);
  const row = (await client.query("SELECT state FROM shift4_ledgers WHERE tenant_id=$1 FOR UPDATE", [tenantId])).rows[0];
  const state = row?.state ?? { ...emptyState, balances: [] };
  state.balances ??= [];
  const key = JSON.stringify([tenantId, memberId]);
  const index = state.balances.findIndex((item: [string, number]) => item[0] === key);
  const before = index < 0 ? 0 : Number(state.balances[index][1]);
  let after = before + units;
  if (floorAtZero && after < 0) after = Math.min(before, 0);
  if (!Number.isSafeInteger(after) || after > 2_147_483_647) throw new PosPurchaseError("BALANCE_OVERFLOW", "Point balance is out of range.");
  if (index < 0) state.balances.push([key, after]); else state.balances[index][1] = after;
  await client.query("UPDATE shift4_ledgers SET state=$2,updated_at=now() WHERE tenant_id=$1", [tenantId, state]);
  return after - before;
}

const outcomeOf = (row: any, duplicate: boolean): PurchaseOutcome => ({
  id: row.id, status: row.status, memberId: row.member_id ?? null, points: (row.points_units - row.reversed_units) / 100, duplicate,
});

/** Records one purchase. Matched members earn points when the business has Loyalty points on. */
export async function recordPosPurchase(p: PosPurchase): Promise<PurchaseOutcome> {
  const eligible = checkPurchase(p);
  const externalId = p.externalId.trim();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialise by purchase so two copies of one webhook cannot both earn.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`pos:${p.tenantId}:${p.provider}:${externalId}`]);
    const prior = (await client.query(
      "SELECT * FROM pos_purchases WHERE tenant_id=$1 AND provider=$2 AND external_id=$3", [p.tenantId, p.provider, externalId])).rows[0];
    if (prior) { await client.query("COMMIT"); return outcomeOf(prior, true); }
    const memberId = await findMember(client, p.tenantId, p.customer);
    const pointsOn = await hasModule(p.tenantId, "points", client);
    let status: PurchaseOutcome["status"] = memberId ? (pointsOn && eligible > 0 ? "applied" : "no_points") : "unmatched";
    let units = 0;
    if (status === "applied") units = await changeBalance(client, p.tenantId, memberId!, eligible, false);
    const row = (await client.query(
      `INSERT INTO pos_purchases(tenant_id,provider,external_id,member_id,amount_cents,eligible_cents,currency,occurred_at,status,points_units)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [p.tenantId, p.provider, externalId, memberId, p.amountCents, eligible, (p.currency ?? "USD").slice(0, 3).toUpperCase(), p.occurredAt, status, units])).rows[0];
    await client.query("COMMIT");
    queueWalletSync(p.tenantId);
    return outcomeOf(row, false);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

/**
 * Voids a purchase after a POS void or full refund: points it earned come back off the balance, never
 * below zero (points already spent are not clawed into debt). Unknown purchases are ignored.
 */
export async function voidPosPurchase(tenantId: string, provider: string, externalId: string): Promise<PurchaseOutcome | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`pos:${tenantId}:${provider}:${externalId.trim()}`]);
    const row = (await client.query(
      "SELECT * FROM pos_purchases WHERE tenant_id=$1 AND provider=$2 AND external_id=$3 FOR UPDATE", [tenantId, provider, externalId.trim()])).rows[0];
    if (!row) { await client.query("COMMIT"); return null; }
    if (row.status === "voided") { await client.query("COMMIT"); return outcomeOf(row, true); }
    let reversed = 0;
    if (row.member_id && row.points_units > 0) reversed = -(await changeBalance(client, tenantId, row.member_id, -row.points_units, true));
    const updated = (await client.query(
      "UPDATE pos_purchases SET status='voided', reversed_units=$2, voided_at=now() WHERE id=$1 RETURNING *", [row.id, reversed])).rows[0];
    await client.query("COMMIT");
    queueWalletSync(tenantId);
    return outcomeOf(updated, false);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

/** Purchase counts for the owner's POS page: last 30 days. */
export async function posPurchaseSummary(tenantId: string) {
  const r = await pool.query(
    `SELECT provider,
            count(*)::int AS purchases,
            count(*) FILTER (WHERE status='applied')::int AS matched,
            count(*) FILTER (WHERE status='unmatched')::int AS unmatched,
            COALESCE(sum(points_units - reversed_units) FILTER (WHERE status IN ('applied','voided')),0)::bigint AS units,
            max(occurred_at) AS last_purchase_at
       FROM pos_purchases WHERE tenant_id=$1 AND occurred_at > now() - interval '30 days'
      GROUP BY provider ORDER BY provider`, [tenantId]);
  return r.rows.map((x) => ({ ...x, points: Number(x.units) / 100, units: undefined }));
}
