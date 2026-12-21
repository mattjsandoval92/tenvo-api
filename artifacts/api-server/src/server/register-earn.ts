// Scan to earn: at a business whose register doesn't send purchases to Tenvo, staff find the guest
// (staff code or card scan) and type the check total. It goes through the same purchase intake as Clover,
// so a check number can't earn twice in a day, undoing takes the points back, and wallet cards update.
//
// Limits keep one bartender from handing out points: a cap per check (higher for managers), a few earns
// per guest per day, and staff may undo only their own earn, shortly after. Every earn is audit logged.
import { pool } from "@workspace/db";
import { recordPosPurchase, voidPosPurchase, type PurchaseOutcome } from "./pos/purchases";
import { validZone } from "./loyalty-weekly";

export const REGISTER_PROVIDER = "register";
export const STAFF_MAX_CENTS = 30_000; // $300
export const MANAGER_MAX_CENTS = 200_000; // $2,000
export const EARNS_PER_GUEST_PER_DAY = 4;
export const STAFF_UNDO_MINUTES = 15;

export class RegisterEarnError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}

const isManager = (role: string | undefined) => role === "manager" || role === "owner" || role === "platform_admin";

/**
 * Staff add points by hand only where nothing else does. Square and SkyTab send purchases themselves,
 * and so does Clover once connected; adding by hand there would pay twice.
 */
export async function registerEarnStatus(tenantId: string, role?: string) {
  const t = (await pool.query("SELECT pos_provider FROM tenants WHERE id=$1", [tenantId])).rows[0];
  const provider = (t?.pos_provider as string | undefined) ?? "manual";
  let automatic = provider === "square" || provider === "shift4";
  if (provider === "clover") {
    const c = await pool.query(
      "SELECT 1 FROM tenant_pos_connections WHERE tenant_id=$1 AND provider='clover' AND status='connected'", [tenantId],
    ).catch(() => ({ rows: [] as unknown[] }));
    automatic = c.rows.length > 0;
  }
  return { enabled: !automatic, maxCents: isManager(role) ? MANAGER_MAX_CENTS : STAFF_MAX_CENTS };
}

/** The business's own calendar day, so check numbers that restart each morning stay unique. */
async function localDay(tenantId: string) {
  const zone = validZone((await pool.query("SELECT timezone FROM tenants WHERE id=$1", [tenantId])).rows[0]?.timezone);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return { zone, day };
}

/** "#1042" → "1042". Empty means no check number; anything odd is refused. */
export function cleanCheckNumber(value: unknown): { ok: true; check: string | null } | { ok: false } {
  if (value === undefined || value === null || value === "") return { ok: true, check: null };
  if (typeof value !== "string") return { ok: false };
  const v = value.trim().replace(/^#/, "");
  if (!v) return { ok: true, check: null };
  return /^[A-Za-z0-9-]{1,20}$/.test(v) ? { ok: true, check: v.toUpperCase() } : { ok: false };
}

export async function earnAtRegister(input: {
  tenantId: string; memberId: string; amountCents: unknown; check?: unknown; idempotencyKey: unknown;
  staffUserId: string | null; role: string | undefined;
}): Promise<PurchaseOutcome & { check: string | null; amountCents: number }> {
  const { tenantId, memberId, staffUserId, role } = input;
  const status = await registerEarnStatus(tenantId, role);
  if (!status.enabled) throw new RegisterEarnError("EARN_AUTOMATIC", "Points come in from your register here. Add the guest to the check instead.", 409);
  const amount = input.amountCents;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 100) throw new RegisterEarnError("INVALID_AMOUNT", "Enter the check total, at least $1.");
  if (amount > status.maxCents) {
    throw new RegisterEarnError("OVER_LIMIT", isManager(role)
      ? `Checks over $${status.maxCents / 100} can't earn points here.`
      : `Checks over $${status.maxCents / 100} need a manager.`);
  }
  const cleaned = cleanCheckNumber(input.check);
  if (!cleaned.ok) throw new RegisterEarnError("INVALID_CHECK", "Check numbers are letters and numbers only.");
  const check = cleaned.check;
  const key = typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
  if (key.length < 8 || key.length > 128) throw new RegisterEarnError("INVALID_REQUEST", "Missing request key.");
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) throw new RegisterEarnError("MEMBER_NOT_FOUND", "Member was not found.", 404);

  const member = (await pool.query("SELECT id FROM members WHERE id=$1 AND tenant_id=$2 AND status='active'", [memberId, tenantId])).rows[0];
  if (!member) throw new RegisterEarnError("MEMBER_NOT_FOUND", "Member was not found.", 404);

  const { zone, day } = await localDay(tenantId);
  const externalId = check ? `check:${day}:${check}` : `key:${key}`;
  const prior = (await pool.query(
    "SELECT member_id FROM pos_purchases WHERE tenant_id=$1 AND provider=$2 AND external_id=$3", [tenantId, REGISTER_PROVIDER, externalId])).rows[0];
  if (prior && check) throw new RegisterEarnError("CHECK_ALREADY_EARNED", `Check ${check} already earned points today.`, 409);
  if (!prior) {
    const today = (await pool.query(
      `SELECT count(*)::int AS n FROM pos_purchases
        WHERE tenant_id=$1 AND provider=$2 AND member_id=$3 AND status<>'voided'
          AND (occurred_at AT TIME ZONE $4)::date = $5::date`, [tenantId, REGISTER_PROVIDER, memberId, zone, day])).rows[0].n;
    if (today >= EARNS_PER_GUEST_PER_DAY && !isManager(role)) {
      throw new RegisterEarnError("DAILY_LIMIT", `This guest already earned ${today} times today. A manager can add more.`, 429);
    }
  }

  const outcome = await recordPosPurchase({
    // 1 point per whole dollar: $24.50 earns 24, so balances stay whole numbers.
    tenantId, provider: REGISTER_PROVIDER, externalId, amountCents: amount, eligibleCents: Math.floor(amount / 100) * 100,
    occurredAt: new Date(), customer: { memberId },
  });
  if (!outcome.duplicate) {
    await pool.query(
      `INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,details)
       VALUES($1,$2,'points.register_earn','pos_purchase',$3,$4)`,
      [tenantId, staffUserId, outcome.id, { memberId, amountCents: amount, check, points: outcome.points }]);
  }
  return { ...outcome, check, amountCents: amount };
}

/** Takes an earn back. Staff: only their own, within a few minutes. Managers: any register earn. */
export async function undoRegisterEarn(input: { tenantId: string; purchaseId: string; staffUserId: string | null; role: string | undefined }) {
  const { tenantId, purchaseId, staffUserId, role } = input;
  if (!/^[0-9a-f-]{36}$/i.test(purchaseId)) throw new RegisterEarnError("NOT_FOUND", "That earn was not found.", 404);
  const row = (await pool.query(
    `SELECT p.external_id, p.created_at,
            (SELECT a.staff_user_id FROM admin_audit_logs a
              WHERE a.tenant_id=p.tenant_id AND a.action='points.register_earn' AND a.entity_id=p.id LIMIT 1) AS staff_user_id
       FROM pos_purchases p
      WHERE p.id=$1 AND p.tenant_id=$2 AND p.provider=$3`, [purchaseId, tenantId, REGISTER_PROVIDER])).rows[0];
  if (!row) throw new RegisterEarnError("NOT_FOUND", "That earn was not found.", 404);
  if (!isManager(role)) {
    const own = !!row.staff_user_id && row.staff_user_id === staffUserId;
    const fresh = Date.now() - new Date(row.created_at).getTime() < STAFF_UNDO_MINUTES * 60_000;
    if (!own || !fresh) throw new RegisterEarnError("UNDO_NOT_ALLOWED", `Staff can undo their own earn for ${STAFF_UNDO_MINUTES} minutes. Ask a manager.`, 403);
  }
  const outcome = await voidPosPurchase(tenantId, REGISTER_PROVIDER, row.external_id);
  if (outcome && !outcome.duplicate) {
    await pool.query(
      `INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,details)
       VALUES($1,$2,'points.register_earn_undone','pos_purchase',$3,$4)`, [tenantId, staffUserId, purchaseId, { memberId: outcome.memberId }]);
  }
  return outcome;
}
