import { hasModule } from "../server/tenant-modules";
import { Router } from "express";
import { createHash } from "node:crypto";
import { pool } from "@workspace/db";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { normalizeMemberPhone } from "../server/member-auth";
import { requireLoyaltyMode } from "../server/services/tenant-mode";
import { findActiveReward, rewardNames, rewardsForBalance } from "../server/loyalty-rewards";
import { queueWalletSync } from "../server/wallet/passes";
import { consumeLookupAttempt } from "../server/services/lookup-rate-limit";
import { RegisterEarnError, earnAtRegister, registerEarnStatus, undoRegisterEarn } from "../server/register-earn";

const router = Router();
router.use(["/admin/points", "/admin/pos-test"], requireStaff(), requireLoyaltyMode);
const emptyState = { version: 1, balances: [], offers: [], purchases: [] };
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sandboxAllowed = () =>
  process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
/** The token from a scanned card: `tenvo:member:<token>` or the bare token. */
export function scannedToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let token = value.trim();
  if (token.startsWith("tenvo:")) {
    if (!token.startsWith("tenvo:member:")) return undefined;
    token = token.slice("tenvo:member:".length);
  }
  return token.length >= 32 && token.length <= 128 && /^[A-Za-z0-9_-]+$/.test(token) ? token : undefined;
}
function bad(res: any, error: string, message: string, status = 400) { res.status(status).json({ error, message }); }
/** Points work for any business with the Loyalty points module switched on. */
async function hammerPilotEnabled(tenantId: string | undefined, query = pool): Promise<boolean> {
  return hasModule(tenantId, "points", query);
}

router.get("/admin/points/lookup", requireStaff("staff"), async (req: TenantRequest, res) => {
  const phone = typeof req.query.phone === "string" ? normalizeMemberPhone(req.query.phone) : "";
  const email = typeof req.query.email === "string" ? req.query.email.trim().toLowerCase() : "";
  const pass = typeof req.query.pass === "string" ? req.query.pass.trim() : "";
  // Staff code (4 digits on the card) or a scanned card QR (tenvo:member:<token>).
  const code = typeof req.query.code === "string" ? req.query.code.trim() : "";
  const qr = scannedToken(req.query.qr);
  if (req.query.qr !== undefined && !qr) return bad(res, "INVALID_LOOKUP", "That code isn't a member card.");
  if (code && !/^\d{4}$/.test(code)) return bad(res, "INVALID_LOOKUP", "Staff codes are 4 digits.");
  if (!phone && !email && !pass && !code && !qr) return bad(res, "INVALID_LOOKUP", "Phone, email, staff code, or card is required.");
  if (code || qr) {
    const staffUserId = req.principal?.staffUserId;
    if (!staffUserId) return bad(res, "STAFF_AUTH_REQUIRED", "Staff authentication is required.", 403);
    if (!(await consumeLookupAttempt(req.tenantId!, staffUserId, req.ip || "unknown")))
      return bad(res, "LOOKUP_RATE_LIMITED", "Too many lookups. Try again in a minute.", 429);
  }
  const result = await pool.query(
    `SELECT m.id,m.name,m.email,m.phone,m.status,
      COALESCE((SELECT (b->>1)::bigint FROM jsonb_array_elements(l.state->'balances') b
        WHERE (b->>0)::jsonb = jsonb_build_array(m.tenant_id::text,m.id::text)),0) AS points_units
      FROM members m LEFT JOIN shift4_ledgers l ON l.tenant_id=m.tenant_id
      LEFT JOIN passes p ON p.member_id=m.id AND p.tenant_id=m.tenant_id
      WHERE m.tenant_id=$1 AND (
        ($2 <> '' AND m.phone IS NOT NULL AND regexp_replace(m.phone,'[^0-9]','','g')=regexp_replace($2,'[^0-9]','','g'))
        OR ($3 <> '' AND lower(COALESCE(m.email,''))=$3)
        OR ($4 <> '' AND p.public_id=$4)
        OR ($5 <> '' AND EXISTS (SELECT 1 FROM member_identifiers i WHERE i.tenant_id=m.tenant_id AND i.member_id=m.id AND i.lookup_code=$5))
        OR ($6 <> '' AND EXISTS (SELECT 1 FROM member_identifiers i WHERE i.tenant_id=m.tenant_id AND i.member_id=m.id AND i.qr_token=$6))
      )
      `, [req.tenantId, phone, email, pass, code, qr ?? ""]);
  if (result.rows.length > 1) return bad(res, "AMBIGUOUS_PHONE", "More than one member matches that phone number.", 409);
  const member = result.rows[0];
  if (!member) return bad(res, "MEMBER_NOT_FOUND", code ? "No member has that staff code." : qr ? "That card isn't for a member here." : "No member matched that phone number.", 404);
  const balance = Number(member.points_units) / 100;
  member.points_balance = balance;
  member.spendableBalance = balance;
  const earned = await pool.query(
    `SELECT (SELECT COALESCE(sum(COALESCE(earned_units::bigint,0)),0) FROM shift4_events WHERE tenant_id=$1 AND member_id=$2 AND outcome='applied')
          + (SELECT COALESCE(sum(points_units-reversed_units),0) FROM pos_purchases WHERE tenant_id=$1 AND member_id=$2)::bigint AS earned`,
    [req.tenantId, member.id],
  );
  member.lifetimeEarned = Number(earned.rows[0]?.earned ?? 0) / 100;
  delete member.points_units;
  res.json({ member, rewards: await rewardsForBalance(req.tenantId, balance) });
});

router.get("/admin/points/members/:memberId", requireStaff("staff"), async (req: TenantRequest, res) => {
  const member = await pool.query("SELECT id,name,email,phone,status FROM members WHERE id=$1 AND tenant_id=$2", [req.params.memberId, req.tenantId]);
  if (!member.rows[0]) return bad(res, "MEMBER_NOT_FOUND", "Member was not found.", 404);
  const history = await pool.query(
    `SELECT id::text,delta_units/100 AS delta,reason,created_at,
            NULL::text AS reward_id,NULL::text AS reward_name,
            NULL::int AS points_spent,NULL::uuid AS staff_user_id,NULL::uuid AS location_id
       FROM purchase_point_adjustments
       WHERE tenant_id=$1 AND member_id=$2
     UNION ALL
      SELECT id::text,
       (COALESCE(earned_units::bigint,0)-COALESCE(spent_units::bigint,0))/100 AS delta,
        operation AS reason,created_at,NULL::text,NULL::text,NULL::int,NULL::uuid,NULL::uuid
       FROM shift4_events
       WHERE tenant_id=$1 AND member_id=$2 AND outcome='applied'
      UNION ALL
      SELECT id::text,(points_units-reversed_units)/100,
             CASE WHEN provider='register' AND status='voided' THEN 'register_undone' WHEN provider='register' THEN 'register' ELSE provider||' purchase' END,
             occurred_at,NULL::text,NULL::text,NULL::int,NULL::uuid,NULL::uuid
        FROM pos_purchases
       WHERE tenant_id=$1 AND member_id=$2 AND points_units>0
      UNION ALL
      SELECT r.id::text,-r.points,r.reward_id,
             r.created_at,r.reward_id,
             CASE r.reward_id WHEN 'fries' THEN 'Fries' WHEN 'classic-burger' THEN 'Classic Burger' ELSE r.reward_id END,
             r.points,r.staff_user_id,r.location_id
        FROM purchase_point_redemptions r
       WHERE r.tenant_id=$1 AND r.member_id=$2
     ORDER BY created_at DESC LIMIT 100`, [req.tenantId, req.params.memberId]);
  const ledger = await pool.query("SELECT state FROM shift4_ledgers WHERE tenant_id=$1", [req.tenantId]);
  const state = ledger.rows[0]?.state ?? emptyState;
  const key = JSON.stringify([req.tenantId, req.params.memberId]);
  const units = (state.balances ?? []).find((item: any[]) => item[0] === key)?.[1] ?? 0;
  const earned = await pool.query(
    `SELECT (SELECT COALESCE(sum(COALESCE(earned_units::bigint,0)),0) FROM shift4_events WHERE tenant_id=$1 AND member_id=$2 AND outcome='applied')
          + (SELECT COALESCE(sum(points_units-reversed_units),0) FROM pos_purchases WHERE tenant_id=$1 AND member_id=$2)::bigint AS earned`,
    [req.tenantId, req.params.memberId],
  );
  const spendableBalance = Number(units) / 100;
  const names = await rewardNames(req.tenantId);
  res.json({
    member: {
      ...member.rows[0],
      points_balance: spendableBalance,
      spendableBalance,
      lifetimeEarned: Number(earned.rows[0]?.earned ?? 0) / 100,
    },
    history: history.rows.map((row) => {
      const entry = { ...row, delta: Number(row.delta) };
      return row.reward_id ? { ...entry, reward_name: names.get(row.reward_id) ?? row.reward_id } : entry;
    }),
    rewards: await rewardsForBalance(req.tenantId, spendableBalance),
    earn: await registerEarnStatus(req.tenantId!, req.session?.staffRole),
  });
});

/** Scan to earn: staff type the check total for a guest they just found. */
router.post("/admin/points/members/:memberId/earn", requireStaff("staff"), async (req: TenantRequest, res) => {
  if (!(await hammerPilotEnabled(req.tenantId))) return bad(res, "POINTS_NOT_AVAILABLE", "Loyalty points are not on for this business.", 404);
  try {
    const { amountCents, check, idempotencyKey } = req.body ?? {};
    const r = await earnAtRegister({
      tenantId: req.tenantId!, memberId: String(req.params.memberId), amountCents, check, idempotencyKey,
      staffUserId: req.principal?.staffUserId ?? req.session?.staffUserId ?? null, role: req.session?.staffRole,
    });
    res.json({ id: r.id, points: r.points, check: r.check, amountCents: r.amountCents, duplicate: r.duplicate });
  } catch (e) {
    if (e instanceof RegisterEarnError) return bad(res, e.code, e.message, e.status);
    req.log.error({ err: e }, "Register earn failed");
    bad(res, "EARN_FAILED", "Couldn't add points. Try again.", 500);
  }
});

/** Takes back a register earn (a typo, or the wrong guest). */
router.post("/admin/points/earns/:purchaseId/undo", requireStaff("staff"), async (req: TenantRequest, res) => {
  try {
    const r = await undoRegisterEarn({
      tenantId: req.tenantId!, purchaseId: String(req.params.purchaseId),
      staffUserId: req.principal?.staffUserId ?? req.session?.staffUserId ?? null, role: req.session?.staffRole,
    });
    if (!r) return bad(res, "NOT_FOUND", "That earn was not found.", 404);
    res.json({ id: r.id, status: r.status });
  } catch (e) {
    if (e instanceof RegisterEarnError) return bad(res, e.code, e.message, e.status);
    req.log.error({ err: e }, "Register earn undo failed");
    bad(res, "UNDO_FAILED", "Couldn't undo. Try again.", 500);
  }
});

router.post("/admin/points/redeem", requireStaff("staff"), async (req: TenantRequest, res) => {
  if (!(await hammerPilotEnabled(req.tenantId))) {
    return bad(res, "PILOT_NOT_AVAILABLE", "Points reward redemption is not available for this tenant.", 404);
  }
  const { memberId, rewardId, locationId, idempotencyKey } = req.body ?? {};
  const reward = await findActiveReward(req.tenantId, rewardId);
  if (typeof memberId !== "string" || !reward || typeof locationId !== "string" ||
      typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 8 ||
      idempotencyKey.length > 128) {
    return bad(res, "INVALID_REDEMPTION", "memberId, rewardId, locationId, and idempotencyKey are required.");
  }
  const fp = fingerprint({ memberId, rewardId, locationId });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `${req.tenantId}:${idempotencyKey}`,
    ]);
    const member = (await client.query(
      "SELECT id FROM members WHERE id=$1 AND tenant_id=$2 AND status='active'",
      [memberId, req.tenantId],
    )).rows[0];
    if (!member) { await client.query("ROLLBACK"); return bad(res, "MEMBER_NOT_FOUND", "Member was not found.", 404); }
    const location = (await client.query(
      "SELECT id FROM locations WHERE id=$1 AND tenant_id=$2 AND active=true",
      [locationId, req.tenantId],
    )).rows[0];
    if (!location) { await client.query("ROLLBACK"); return bad(res, "INVALID_LOCATION", "An active tenant location is required."); }
    await client.query(
      "INSERT INTO shift4_ledgers(tenant_id,state) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [req.tenantId, emptyState],
    );
    const prior = (await client.query(
      "SELECT * FROM purchase_point_redemptions WHERE tenant_id=$1 AND idempotency_key=$2",
      [req.tenantId, idempotencyKey],
    )).rows[0];
    if (prior) {
      if (prior.fingerprint !== fp) { await client.query("ROLLBACK"); return bad(res, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used.", 409); }
      const priorLedger = (await client.query("SELECT state FROM shift4_ledgers WHERE tenant_id=$1", [req.tenantId])).rows[0]?.state;
      const priorKey = JSON.stringify([req.tenantId, memberId]);
      const priorUnits = (priorLedger?.balances ?? []).find((item: any[]) => item[0] === priorKey)?.[1] ?? 0;
      await client.query("COMMIT");
      return res.json({ id: prior.id, rewardId: prior.reward_id, points: prior.points, spendableBalance: Number(priorUnits) / 100 });
    }
    const ledger = (await client.query(
      "SELECT state FROM shift4_ledgers WHERE tenant_id=$1 FOR UPDATE", [req.tenantId],
    )).rows[0];
    const state = ledger.state;
    const key = JSON.stringify([req.tenantId, memberId]);
    const index = state.balances.findIndex((item: any[]) => item[0] === key);
    const before = index < 0 ? 0 : Number(state.balances[index][1]);
    const cost = reward.points * 100;
    if (before < cost) { await client.query("ROLLBACK"); return bad(res, "INSUFFICIENT_POINTS", "Insufficient point balance.", 409); }
    const after = before - cost;
    if (index < 0) state.balances.push([key, after]); else state.balances[index][1] = after;
    await client.query("UPDATE shift4_ledgers SET state=$2,updated_at=now() WHERE tenant_id=$1", [req.tenantId, state]);
    const inserted = (await client.query(
      `INSERT INTO purchase_point_redemptions
       (tenant_id,member_id,location_id,staff_user_id,reward_id,points,idempotency_key,fingerprint)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [req.tenantId, memberId, locationId, req.principal?.staffUserId, rewardId, reward.points, idempotencyKey, fp],
    )).rows[0];
    await client.query(
      `INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,reason,details)
       VALUES($1,$2,'purchase_points.redeemed','member',$3,$4,$5)`,
      [req.tenantId, req.principal?.staffUserId, memberId, reward.name, { rewardId, points: reward.points, locationId }],
    );
    await client.query("COMMIT");
    queueWalletSync(req.tenantId);
    return res.json({ id: inserted.id, rewardId, reward: reward.name, points: reward.points, spendableBalance: after / 100 });
  } catch {
    await client.query("ROLLBACK");
    return bad(res, "REDEMPTION_FAILED", "Unable to redeem reward.", 500);
  } finally { client.release(); }
});

router.post("/admin/points/members/:memberId/adjustments", requireStaff("manager"), async (req: TenantRequest, res) => {
  const { delta, reason, idempotencyKey, confirm } = req.body ?? {};
  const normalizedReason = typeof reason === "string" ? reason.trim() : "";
  if (
    !Number.isSafeInteger(delta) ||
    delta === 0 ||
    Math.abs(delta) > 1_000_000 ||
    normalizedReason.length < 3 ||
    normalizedReason.length > 240 ||
    typeof idempotencyKey !== "string" ||
    idempotencyKey.length < 8 ||
    idempotencyKey.length > 128 ||
    confirm !== true
  )
    return bad(res, "INVALID_ADJUSTMENT", "An integer delta, reason, idempotency key, and confirmation are required.");
  const fp = fingerprint({ memberId: req.params.memberId, delta, reason: normalizedReason });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const member = (await client.query("SELECT id FROM members WHERE id=$1 AND tenant_id=$2", [req.params.memberId, req.tenantId])).rows[0];
    if (!member) { await client.query("ROLLBACK"); return bad(res, "MEMBER_NOT_FOUND", "Member was not found.", 404); }
    await client.query("INSERT INTO shift4_ledgers(tenant_id,state) VALUES($1,$2) ON CONFLICT DO NOTHING", [req.tenantId, emptyState]);
    const row = (await client.query("SELECT state FROM shift4_ledgers WHERE tenant_id=$1 FOR UPDATE", [req.tenantId])).rows[0];
    const prior = (await client.query("SELECT * FROM purchase_point_adjustments WHERE tenant_id=$1 AND idempotency_key=$2", [req.tenantId, idempotencyKey])).rows[0];
    if (prior) {
      if (prior.fingerprint !== fp) { await client.query("ROLLBACK"); return bad(res, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used.", 409); }
      await client.query("COMMIT"); return res.json({ id: prior.id, delta: prior.delta_units / 100, before: prior.before_units / 100, after: prior.after_units / 100 });
    }
    const state = row.state; const key = JSON.stringify([req.tenantId, req.params.memberId]);
    const index = state.balances.findIndex((item: any[]) => item[0] === key);
    const before = index < 0 ? 0 : Number(state.balances[index][1]); const change = delta * 100; const after = before + change;
    if (after < 0) { await client.query("ROLLBACK"); return bad(res, "INSUFFICIENT_POINTS", "Point balance cannot be negative.", 409); }
    if (!Number.isSafeInteger(after) || after > 2_147_483_647) { await client.query("ROLLBACK"); return bad(res, "BALANCE_OVERFLOW", "Point balance is out of range.", 409); }
    if (index < 0) state.balances.push([key, after]); else state.balances[index][1] = after;
    await client.query("UPDATE shift4_ledgers SET state=$2,updated_at=now() WHERE tenant_id=$1", [req.tenantId, state]);
    const inserted = (await client.query(
      `INSERT INTO purchase_point_adjustments(tenant_id,member_id,staff_user_id,delta_units,reason,before_units,after_units,idempotency_key,fingerprint)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [req.tenantId, req.params.memberId, req.principal?.staffUserId, change, normalizedReason, before, after, idempotencyKey, fp])).rows[0];
    await client.query("INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,reason,details) VALUES($1,$2,'purchase_points.adjusted','member',$3,$4,$5)", [req.tenantId, req.principal?.staffUserId, req.params.memberId, normalizedReason, { deltaPoints: delta, beforePoints: before / 100, afterPoints: after / 100 }]);
    await client.query("COMMIT");
    queueWalletSync(req.tenantId);
    res.json({ id: inserted.id, delta, before: before / 100, after: after / 100 });
  } catch { await client.query("ROLLBACK"); bad(res, "ADJUSTMENT_FAILED", "Unable to apply adjustment.", 500); } finally { client.release(); }
});

router.get("/admin/pos-test/balances", requireStaff("manager"), async (req: TenantRequest, res) => {
  if (!sandboxAllowed()) { res.status(404).end(); return; }
  const balances = await pool.query("SELECT phone,name,points FROM pos_test_members WHERE tenant_id=$1 ORDER BY phone", [req.tenantId]);
  const auditLog = await pool.query("SELECT action,details,created_at FROM pos_test_transactions WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100", [req.tenantId]);
  res.json({ balances: balances.rows, auditLog: auditLog.rows });
});

router.post("/admin/pos-test/init-members", requireStaff("manager"), async (req: TenantRequest, res) => {
  if (!sandboxAllowed()) { res.status(404).end(); return; }
  await pool.query(`INSERT INTO pos_test_members(tenant_id,phone,name) VALUES ($1,'+15550000001','Synthetic One'),($1,'+15550000002','Synthetic Two') ON CONFLICT DO NOTHING`, [req.tenantId]);
  res.json({ status: "ok" });
});

async function sandboxMutation(req: TenantRequest, res: any, action: string) {
  if (!sandboxAllowed()) return res.status(404).end();
  const body = req.body ?? {};
  if (typeof body.idempotencyKey !== "string" || body.idempotencyKey.length < 8 || body.idempotencyKey.length > 128)
    return bad(res, "INVALID_IDEMPOTENCY", "An idempotency key is required.");
  if (
    ((action === "refund" || action === "accrue" || action === "redeem") &&
      (typeof body.orderId !== "string" || !body.orderId.trim())) ||
    (action !== "refund" && !normalizeMemberPhone(body.phone))
  )
    return bad(res, "INVALID_REQUEST", action === "refund" ? "An order ID is required." : "A valid phone number is required.");
  const phone = normalizeMemberPhone(body.phone);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let member;
    if (action === "refund") {
      const original = (await client.query("SELECT * FROM pos_test_transactions WHERE tenant_id=$1 AND order_id=$2 AND action='accrue' FOR UPDATE", [req.tenantId, body.orderId])).rows[0];
      if (!original) { await client.query("ROLLBACK"); return bad(res, "ORDER_NOT_FOUND", "Sandbox order was not found.", 404); }
      member = (await client.query("SELECT * FROM pos_test_members WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [req.tenantId, original.member_id])).rows[0];
    } else {
      member = (await client.query("SELECT * FROM pos_test_members WHERE tenant_id=$1 AND phone=$2 FOR UPDATE", [req.tenantId, phone])).rows[0];
    }
    if (!member) { await client.query("ROLLBACK"); return bad(res, "SANDBOX_MEMBER_NOT_FOUND", "Synthetic member was not found.", 404); }
    const idem = body.idempotencyKey;
    const fp = fingerprint({ action, phone: action === "refund" ? undefined : phone, orderId: body.orderId, points: body.points, eligibleDollars: body.eligibleDollars });
    const prior = (await client.query("SELECT * FROM pos_test_transactions WHERE tenant_id=$1 AND idempotency_key=$2", [req.tenantId, idem])).rows[0];
    if (prior) {
      if (prior.fingerprint !== fp) { await client.query("ROLLBACK"); return bad(res, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used.", 409); }
      await client.query("COMMIT"); return res.json({ status: "ok", points: member.points });
    }
    if (action === "accrue") {
      const sameOrder = (await client.query(
        "SELECT * FROM pos_test_transactions WHERE tenant_id=$1 AND order_id=$2 AND action='accrue'",
        [req.tenantId, body.orderId],
      )).rows[0];
      if (sameOrder) {
        if (sameOrder.fingerprint !== fp) {
          await client.query("ROLLBACK");
          return bad(res, "ORDER_CONFLICT", "Sandbox order was already submitted with different values.", 409);
        }
        await client.query("COMMIT");
        return res.json({ status: "ok", points: member.points, duplicate: true });
      }
    }
    let delta = action === "accrue" ? body.eligibleDollars : -body.points;
    if (action === "refund") {
      const original = (await client.query("SELECT * FROM pos_test_transactions WHERE tenant_id=$1 AND order_id=$2 AND action='accrue'", [req.tenantId, body.orderId])).rows[0];
      if (!original) { await client.query("ROLLBACK"); return bad(res, "ORDER_NOT_FOUND", "Sandbox order was not found.", 404); }
      const refunded = await client.query("SELECT 1 FROM pos_test_transactions WHERE tenant_id=$1 AND order_id=$2 AND action='refund'", [req.tenantId, body.orderId]);
      if (refunded.rows[0]) { await client.query("COMMIT"); return res.json({ status: "ok", points: member.points, duplicate: true }); }
      delta = -original.delta_points;
      const redemptions = (await client.query("SELECT COALESCE(sum(-delta_points),0) AS points FROM pos_test_transactions WHERE tenant_id=$1 AND member_id=$2 AND action='redeem' AND order_id=$3", [req.tenantId, member.id, body.orderId])).rows[0].points;
      delta += Number(redemptions);
    }
    if (
      !Number.isSafeInteger(delta) ||
      (action !== "refund" && (!Number.isInteger(action === "redeem" ? body.points : body.eligibleDollars) ||
        (action === "redeem" ? body.points : body.eligibleDollars) <= 0)) ||
      (action !== "refund" && member.points + delta < 0)
    ) {
      await client.query("ROLLBACK");
      return bad(res, "INVALID_SANDBOX_OPERATION", "Sandbox balance operation is invalid.", 409);
    }
    const next = member.points + delta;
    await client.query("UPDATE pos_test_members SET points=$2 WHERE id=$1", [member.id, next]);
    await client.query("INSERT INTO pos_test_transactions(tenant_id,member_id,action,order_id,delta_points,idempotency_key,fingerprint,details) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [req.tenantId, member.id, action, body.orderId ?? null, delta, idem, fp, action === "refund" ? `Full refund for ${body.orderId}` : action === "accrue" ? `${body.eligibleDollars} eligible dollars` : `${body.points} points redeemed`]);
    await client.query("COMMIT"); res.json({ status: "ok", points: next });
  } catch { await client.query("ROLLBACK"); bad(res, "SANDBOX_FAILED", "Sandbox operation failed.", 500); } finally { client.release(); }
}
router.post("/admin/pos-test/accrue", requireStaff("manager"), (req, res) => sandboxMutation(req, res, "accrue"));
router.post("/admin/pos-test/redeem", requireStaff("manager"), (req, res) => sandboxMutation(req, res, "redeem"));
router.post("/admin/pos-test/refund", requireStaff("manager"), (req, res) => sandboxMutation(req, res, "refund"));

export default router;