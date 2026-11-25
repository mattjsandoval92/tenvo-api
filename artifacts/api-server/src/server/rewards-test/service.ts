import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import type { RewardsTestIntent, RewardsTestSnapshot } from "../../shared/rewards-test";
import { configuration, providerId, requireConfigured, RewardsTestError, square, SYNTHETIC_PHONE, TEST_SOURCE, verifyAccount, verifySandbox } from "./provider";
import { Actor, createPairing, deviceDto, disconnectDevice, operationDto, readOperation, revokeDevice, statusBase, withWorkspaceLock, WORKSPACE_KEY, workspace } from "./store";
import { latestRewardsTestCursor } from "./webhooks";

const operationKey = (id: string, stage: string) => `rt_${id.replaceAll("-", "")}_${stage}`;
const requestFingerprint = (intent: RewardsTestIntent) => createHash("sha256").update(JSON.stringify({
  requestId: intent.requestId.toLowerCase(), kind: intent.kind, amountCents: intent.amountCents,
  rewardTierId: intent.kind === "redeem" ? intent.rewardTierId : null, confirmed: true,
})).digest("hex");
const operationAgeLimitMs = 12 * 60 * 60 * 1000;
const maxAttempts = 12;

function accountShape(account: any, ws: any) { return verifyAccount(account, ws); }
async function accountSnapshot(ws: any) {
  const account = accountShape((await square(`/v2/loyalty/accounts/${encodeURIComponent(ws.account_id)}`)).loyalty_account, ws);
  return { available: account.balance, lifetime: account.lifetime_points, customerLabel: "Synthetic rewards tester" };
}
async function squareSnapshot(ws: any) {
  const [points, result] = await Promise.all([
    accountSnapshot(ws),
    square("/v2/loyalty/events/search", { query: { filter: { loyalty_account_filter: { loyalty_account_id: ws.account_id } } } }),
  ]);
  const events = Array.isArray(result.events) ? result.events.slice(0, 25) : [];
  return { points, activity: events.map((event: any) => ({
    id: providerId(event.id), type: typeof event.type === "string" ? event.type : "LOYALTY_EVENT",
    points: Number.isSafeInteger(event.accumulate_points?.points) ? event.accumulate_points.points :
      Number.isSafeInteger(event.accumulate_promotion_points?.points) ? event.accumulate_promotion_points.points :
        Number.isSafeInteger(event.redeem_reward?.points) ? -event.redeem_reward.points : null,
    createdAt: typeof event.created_at === "string" && Number.isFinite(Date.parse(event.created_at)) ? new Date(event.created_at).toISOString() : new Date().toISOString(),
  })) };
}
async function readOperations(ws: any) {
  const rows = (await pool.query("SELECT * FROM rewards_test_operations WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 25", [ws.id])).rows;
  return rows.map(operationDto);
}

export async function readRewardsSnapshot(platformAdmin: boolean, expectedWorkspaceId?: string): Promise<RewardsTestSnapshot> {
  const base = statusBase();
  if (!base.enabled) return { ...base, setupNeeded: [...base.setupNeeded, "synthetic_rewards_test_disabled"] };
  if (base.setupNeeded.length) return base;
  try {
    const ws = await workspace(false, expectedWorkspaceId);
    if (!ws) return { ...base, setupNeeded: ["synthetic_workspace_not_provisioned"] };
    const eventCursor = await latestRewardsTestCursor(ws.id);
    const sandbox = await verifySandbox();
    if (ws.program_id !== sandbox.program.id) throw new RewardsTestError("SANDBOX_PROGRAM_MISMATCH", "The sandbox Loyalty program changed. Recheck the isolated workspace.", 409);
    if (!ws.account_id || !ws.customer_id) return {
      ...base, workspace: { id: ws.id, label: "Synthetic rewards tester", environment: "sandbox",
        merchantId: ws.merchant_id, locationId: ws.location_id, programId: ws.program_id }, eventCursor,
      setupNeeded: ["synthetic_account_not_provisioned"],
    };
    const [{ points, activity }, operations, devices] = await Promise.all([
      squareSnapshot(ws), readOperations(ws),
      platformAdmin ? pool.query("SELECT * FROM rewards_test_devices WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 30", [ws.id]) : Promise.resolve({ rows: [] }),
    ]);
    const tiers = (sandbox.program.reward_tiers ?? []).map((tier: any) => ({
      id: providerId(tier.id), name: typeof tier.name === "string" ? tier.name.slice(0, 100) : "Square reward",
      points: Number.isSafeInteger(tier.points) && tier.points > 0 ? tier.points : null,
    })).filter((tier: any) => tier.points !== null);
    return {
      ...base, ready: true, setupNeeded: [],
      workspace: { id: ws.id, label: "Synthetic rewards tester", environment: "sandbox", merchantId: ws.merchant_id, locationId: ws.location_id, programId: ws.program_id },
      points, tiers, activity, operations, eventCursor,
      ...(platformAdmin ? { devices: devices.rows.map(deviceDto) } : {}),
    } as RewardsTestSnapshot;
  } catch (error) {
    if (error instanceof RewardsTestError) {
      return { ...base, message: error.message, setupNeeded: [error.code], ...(error.status >= 500 ? {} : { workspace: null }) };
    }
    return { ...base, storageReady: false, setupNeeded: ["synthetic_test_storage_not_ready"],
      message: "The isolated rewards test schema is not ready. Apply the additive development migration before using this service." };
  }
}

export async function createSyntheticWorkspace() {
  const { program, merchantId, locationId } = await verifySandbox();
  const retired = await pool.query(`SELECT id FROM rewards_test_workspaces
    WHERE merchant_id=$1 AND retired_at IS NOT NULL AND environment='sandbox' AND synthetic=true LIMIT 1`, [merchantId]);
  if (retired.rowCount) throw new RewardsTestError("TEST_RETIRED_MERCHANT",
    "Update the dedicated Sandbox credentials to the new verified merchant before provisioning. Retired merchant history cannot be reused.", 409);
  const row = await pool.query(`INSERT INTO rewards_test_workspaces(key,environment,synthetic,merchant_id,location_id,program_id)
    VALUES($1,'sandbox',true,$2,$3,$4) ON CONFLICT(key) DO UPDATE SET key=EXCLUDED.key RETURNING *`,
    [WORKSPACE_KEY, merchantId, locationId, program.id]);
  let ws = row.rows[0];
  if (ws.environment !== "sandbox" || ws.synthetic !== true || ws.merchant_id !== merchantId
    || ws.location_id !== locationId || ws.program_id !== program.id)
    throw new RewardsTestError("TEST_WORKSPACE_MISMATCH", "The isolated test workspace is bound to a different sandbox merchant or program. No live connection was changed.", 409);
  return withWorkspaceLock(ws.id, async () => {
  if (!ws.account_id || !ws.customer_id) {
    const search = await square("/v2/loyalty/accounts/search", {
      query: { mappings: [{ phone_number: SYNTHETIC_PHONE }] },
      limit: 200,
    });
    // Square omits empty arrays: a successful search with no matches is `{}`.
    // A missing field means zero accounts on this page; a cursor still blocks
    // creation below, and any other non-array value remains unconfirmed.
    const accounts = search.loyalty_accounts === undefined ? [] : search.loyalty_accounts;
    if (!Array.isArray(accounts))
      throw new RewardsTestError("SYNTHETIC_ACCOUNT_SEARCH_UNCONFIRMED", "Square could not verify the reserved synthetic loyalty account.", 502);
    const matches = accounts.filter((account: any) =>
      account?.program_id === ws.program_id && account?.mapping?.phone_number === SYNTHETIC_PHONE);
    if (matches.length > 1)
      throw new RewardsTestError("SYNTHETIC_ACCOUNT_AMBIGUOUS", "More than one matching synthetic loyalty account was found; no account was changed.", 409);
    if (matches.length === 0 && search.cursor)
      throw new RewardsTestError("SYNTHETIC_ACCOUNT_SEARCH_INCOMPLETE", "Square returned incomplete results; no synthetic account was created.", 503);

    let accountId: string;
    let customerId: string;
    if (matches.length === 1) {
      accountId = providerId(matches[0].id);
      customerId = providerId(matches[0].customer_id);
    } else {
      const response = await square("/v2/loyalty/accounts", {
        loyalty_account: { program_id: ws.program_id, mapping: { phone_number: SYNTHETIC_PHONE } },
        idempotency_key: operationKey(ws.provision_key, "account"),
      });
      const account = response.loyalty_account;
      if (!account || account.program_id !== ws.program_id || account.mapping?.phone_number !== SYNTHETIC_PHONE)
        throw new RewardsTestError("SYNTHETIC_ACCOUNT_CREATE_UNCONFIRMED", "Square did not confirm the reserved synthetic loyalty account.", 502);
      accountId = providerId(account.id);
      customerId = providerId(account.customer_id);
    }
    const confirmed = accountShape((await square(`/v2/loyalty/accounts/${encodeURIComponent(accountId)}`)).loyalty_account,
      { ...ws, account_id: accountId, customer_id: customerId });
    const updated = await pool.query(`UPDATE rewards_test_workspaces SET account_id=$1,customer_id=$2
      WHERE id=$3 AND merchant_id=$4 AND location_id=$5 AND program_id=$6 RETURNING *`,
      [confirmed.id, confirmed.customer_id, ws.id, merchantId, locationId, program.id]);
    ws = updated.rows[0];
    if (!ws) throw new RewardsTestError("TEST_WORKSPACE_MISMATCH", "The synthetic workspace binding changed during preparation.", 409);
  } else accountShape((await square(`/v2/loyalty/accounts/${encodeURIComponent(ws.account_id)}`)).loyalty_account, ws);
  return readRewardsSnapshot(true);
  });
}

export async function createRewardsPairing(name: string, lifetimeMinutes: number, staffId: string) {
  return createPairing(name, lifetimeMinutes, staffId);
}
export { revokeDevice as revokeRewardsTestDevice };
export { disconnectDevice as disconnectRewardsTestDevice };

export async function listRewardsTestOperations(expectedWorkspaceId?: string) {
  return readOperations(await workspace(true, expectedWorkspaceId));
}
export async function readRewardsTestOperation(id: string, actor: Actor) {
  return operationDto(await readOperation(id, actor));
}

async function checkDevice(client: import("@workspace/db").PoolClient, deviceId: string | null, wsId: string) {
  if (!deviceId) return;
  const row = await client.query(`SELECT id FROM rewards_test_devices WHERE id=$1 AND workspace_id=$2
    AND revoked_at IS NULL AND expires_at>now()`, [deviceId, wsId]);
  if (!row.rowCount) throw new RewardsTestError("TEST_DEVICE_EXPIRED_OR_REVOKED", "The test device expired or was revoked. Pair again through a platform administrator.", 401);
}
async function saveStep(client: import("@workspace/db").PoolClient, op: any, column: "order_id" | "payment_id" | "reward_id",
  value: string) {
  const result = await client.query(`UPDATE rewards_test_operations SET ${column}=$1,updated_at=now()
    WHERE id=$2 AND workspace_id=$3 RETURNING *`, [providerId(value), op.id, op.workspace_id]);
  if (!result.rowCount) throw new RewardsTestError("TEST_OPERATION_UNAVAILABLE", "The synthetic operation could not be saved.", 503);
  return result.rows[0];
}
async function fetchOrder(id: string) {
  return (await square(`/v2/orders/${encodeURIComponent(id)}`)).order;
}
async function getOperationPayment(id: string) {
  return (await square(`/v2/payments/${encodeURIComponent(id)}`)).payment;
}
async function getReward(id: string) {
  return (await square(`/v2/loyalty/rewards/${encodeURIComponent(id)}`)).reward;
}
async function purchaseOrder(client: import("@workspace/db").PoolClient, op: any, ws: any) {
  if (op.order_id) return fetchOrder(op.order_id);
  const result = await square("/v2/orders", { order: {
    location_id: ws.location_id, customer_id: ws.customer_id,
    reference_id: `RT_${op.id.replaceAll("-", "")}`,
    line_items: [{ name: "SYNTHETIC Tenvo rewards test", quantity: "1",
      base_price_money: { amount: op.amount_cents, currency: "USD" } }],
  }, idempotency_key: operationKey(op.id, "order") });
  if (!result.order || result.order.location_id !== ws.location_id || result.order.customer_id !== ws.customer_id)
    throw new RewardsTestError("SQUARE_ORDER_UNCONFIRMED", "Square did not confirm the isolated synthetic test order.", 502);
  const updated = await saveStep(client, op, "order_id", result.order.id);
  return updated.order_id ? fetchOrder(updated.order_id) : result.order;
}
async function paymentForOrder(client: import("@workspace/db").PoolClient, op: any, order: any, ws: any) {
  if (op.payment_id) return getOperationPayment(op.payment_id);
  const total = order?.net_amount_due_money ?? order?.total_money;
  if (!total || total.currency !== "USD" || !Number.isSafeInteger(total.amount) || total.amount < 0 || total.amount > 10000)
    throw new RewardsTestError("SYNTHETIC_ORDER_AMOUNT_UNSAFE", "Square returned an unsupported synthetic order total. No payment was requested.", 409);
  if (total.amount === 0) {
    if (order.state === "COMPLETED") {
      const paymentIds = [...new Set((order.tenders ?? []).map((tender: any) => tender.payment_id).filter((id: unknown) => typeof id === "string"))];
      if (paymentIds.length === 1) {
        const paymentId = providerId(paymentIds[0]);
        const payment = await getOperationPayment(paymentId);
        if (payment?.status !== "COMPLETED" || payment.order_id !== op.order_id || payment.location_id !== ws.location_id
          || payment.amount_money?.currency !== "USD")
          throw new RewardsTestError("SQUARE_PAYMENT_UNCONFIRMED", "Square has not confirmed the payment attached to this synthetic order.", 502);
        await saveStep(client, op, "payment_id", paymentId);
        return payment;
      }
      // Only a fully discounted redemption may complete without a payment.
      if (op.kind !== "redeem" || paymentIds.length)
        throw new RewardsTestError("SQUARE_PAYMENT_UNRESOLVED", "The completed order does not identify one verified payment. Stop and reconcile this operation.", 409);
      return null;
    }
    const paid = (await square(`/v2/orders/${encodeURIComponent(op.order_id)}/pay`, {
      idempotency_key: operationKey(op.id, "payzero"), payment_ids: [],
    })).order;
    if (!paid || paid.id !== op.order_id || paid.location_id !== ws.location_id) throw new RewardsTestError("SQUARE_PAYMENT_UNCONFIRMED", "Square has not confirmed the zero-balance reward order.", 502);
    return null;
  }
  const result = await square("/v2/payments", {
    source_id: TEST_SOURCE, idempotency_key: operationKey(op.id, "payment"),
    amount_money: { amount: total.amount, currency: "USD" }, order_id: op.order_id,
    location_id: ws.location_id, autocomplete: true,
  });
  if (!result.payment || result.payment.order_id !== op.order_id || result.payment.location_id !== ws.location_id
    || result.payment.amount_money?.amount !== total.amount || result.payment.amount_money?.currency !== "USD")
    throw new RewardsTestError("SQUARE_PAYMENT_UNCONFIRMED", "Square did not confirm the expected synthetic payment. Retry the same operation ID.", 502);
  return getOperationPayment((await saveStep(client, op, "payment_id", result.payment.id)).payment_id);
}
async function payOrder(client: import("@workspace/db").PoolClient, op: any, order: any, ws: any) {
  const payment = await paymentForOrder(client, op, order, ws);
  if (payment && (payment.status !== "COMPLETED" || payment.order_id !== op.order_id
    || payment.location_id !== ws.location_id || payment.amount_money?.currency !== "USD"))
    throw new RewardsTestError("SQUARE_PAYMENT_PENDING", "Square has not confirmed payment yet. Retry this same operation.", 502);
  const paidOrder = await fetchOrder(op.order_id);
  const due = paidOrder?.net_amount_due_money?.amount;
  if (!paidOrder || paidOrder.id !== op.order_id || paidOrder.location_id !== ws.location_id
    || paidOrder.state !== "COMPLETED" || (Number.isSafeInteger(due) && due !== 0))
    throw new RewardsTestError("SQUARE_ORDER_PENDING", "Square has not confirmed that the synthetic order is paid. Retry this same operation.", 502);
  if (op.kind === "redeem") {
    const reward = await getReward(op.reward_id);
    if (!reward || reward.id !== op.reward_id || reward.loyalty_account_id !== ws.account_id
      || reward.order_id !== op.order_id || reward.status !== "REDEEMED")
      throw new RewardsTestError("SQUARE_REWARD_PENDING", "Square has not confirmed the sandbox reward redemption.", 502);
  }
}
async function loyaltyReward(client: import("@workspace/db").PoolClient, op: any, ws: any) {
  if (op.reward_id) {
    const reward = await getReward(op.reward_id);
    if (!reward || reward.loyalty_account_id !== ws.account_id || reward.order_id !== op.order_id || reward.reward_tier_id !== op.tier_id)
      throw new RewardsTestError("SQUARE_REWARD_MISMATCH", "Square could not verify the reserved synthetic reward.", 409);
    return reward;
  }
  const result = await square("/v2/loyalty/rewards", {
    reward: { loyalty_account_id: ws.account_id, reward_tier_id: op.tier_id, order_id: op.order_id },
    idempotency_key: operationKey(op.id, "reward"),
  });
  const reward = result.reward;
  if (!reward || reward.loyalty_account_id !== ws.account_id || reward.order_id !== op.order_id || reward.reward_tier_id !== op.tier_id)
    throw new RewardsTestError("SQUARE_REWARD_UNCONFIRMED", "Square did not confirm the requested synthetic reward reservation.", 502);
  const updated = await saveStep(client, op, "reward_id", reward.id);
  return getReward(updated.reward_id);
}
async function earnPoints(client: import("@workspace/db").PoolClient, op: any, ws: any) {
  if (op.earn_confirmed) return;
  const result = await square(`/v2/loyalty/accounts/${encodeURIComponent(ws.account_id)}/accumulate`, {
    accumulate_points: { order_id: op.order_id }, location_id: ws.location_id, idempotency_key: operationKey(op.id, "earn"),
  });
  if (!Array.isArray(result.events)) throw new RewardsTestError("SQUARE_EARNING_UNCONFIRMED", "Square did not confirm the synthetic loyalty balance update.", 502);
  const account = accountShape((await square(`/v2/loyalty/accounts/${encodeURIComponent(ws.account_id)}`)).loyalty_account, ws);
  if (op.kind === "purchase" && !result.events.some((event: any) =>
    ["ACCUMULATE_POINTS", "ACCUMULATE_PROMOTION_POINTS"].includes(event.type)))
    throw new RewardsTestError("SQUARE_EARNING_NOT_APPLIED", "Square has not confirmed earned points for this purchase. Check the Sandbox program accrual rule and retry the same operation.", 409);
  await client.query("UPDATE rewards_test_operations SET earn_confirmed=true,updated_at=now(),error_code=NULL WHERE id=$1", [op.id]);
}
async function resume(client: import("@workspace/db").PoolClient, row: any): Promise<any> {
  let op = (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1 FOR UPDATE", [row.id])).rows[0];
  if (op.state !== "pending") return op;
  if (Date.now() - new Date(op.created_at).getTime() > operationAgeLimitMs || op.attempts >= maxAttempts) {
    await client.query(`UPDATE rewards_test_operations SET state='needs_review',error_code='OPERATION_REVIEW_REQUIRED',
      lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1`, [op.id]);
    return (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1", [op.id])).rows[0];
  }
  const leaseToken = randomUUID();
  const claimed = await client.query(`UPDATE rewards_test_operations
    SET lease_token=$1,lease_expires_at=now()+interval '3 minutes',attempts=attempts+1,updated_at=now()
    WHERE id=$2 AND state='pending' AND (lease_expires_at IS NULL OR lease_expires_at<=now())
    RETURNING *`, [leaseToken, op.id]);
  if (!claimed.rowCount) return (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1", [op.id])).rows[0];
  op = claimed.rows[0];
  try {
    // The explicit test intent was durably stored before contacting Square.
    // Revoking a device blocks new actions, but does not abandon that saved payment.
    const ws = await workspace();
    if (op.kind === "redeem" && !op.order_id) {
      const order = await purchaseOrder(client, op, ws);
      if (order.location_id !== ws.location_id || order.customer_id !== ws.customer_id)
        throw new RewardsTestError("SYNTHETIC_ORDER_MISMATCH", "Square order does not belong to the reserved synthetic test customer and location.", 409);
      const tiers = (await verifySandbox()).program.reward_tiers ?? [];
      const tier = tiers.find((t: any) => t.id === op.tier_id);
      if (!tier || !Number.isSafeInteger(tier.points) || tier.points <= 0)
        throw new RewardsTestError("SQUARE_REWARD_TIER_UNAVAILABLE", "The selected Square Sandbox reward tier is no longer available.", 409);
      op = (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1", [op.id])).rows[0];
    }
    if (op.kind === "redeem" && !op.reward_id) {
      await loyaltyReward(client, op, ws);
      op = (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1", [op.id])).rows[0];
    }
    if (!op.order_id) {
      await purchaseOrder(client, op, ws);
      op = (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1", [op.id])).rows[0];
    }
    let order = await fetchOrder(op.order_id);
    if (!order || order.id !== op.order_id || order.location_id !== ws.location_id || order.customer_id !== ws.customer_id)
      throw new RewardsTestError("SYNTHETIC_ORDER_MISMATCH", "Square did not verify this order belongs to the synthetic workspace.", 409);
    if (op.kind === "purchase" && order.total_money?.amount !== op.amount_cents)
      throw new RewardsTestError("SYNTHETIC_ORDER_AMOUNT_MISMATCH", "Square order amount does not match this saved test request.", 409);
    await payOrder(client, op, order, ws);
    await earnPoints(client, op, ws);
    await client.query(`UPDATE rewards_test_operations SET state='confirmed',error_code=NULL,updated_at=now() WHERE id=$1`, [op.id]);
  } catch (error) {
    const e = error instanceof RewardsTestError ? error : new RewardsTestError("TEST_SERVICE_UNAVAILABLE", "The Square sandbox has not confirmed this operation.", 502);
    const current = (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1", [op.id])).rows[0];
    const age = Date.now() - new Date(current.created_at).getTime();
    const review = age > operationAgeLimitMs || current.attempts >= maxAttempts || e.status === 409 && [
      "SYNTHETIC_ORDER_MISMATCH", "SYNTHETIC_ORDER_AMOUNT_MISMATCH", "SANDBOX_PROGRAM_MISMATCH",
      "SQUARE_REWARD_MISMATCH", "SYNTHETIC_ACCOUNT_MISMATCH",
    ].includes(e.code);
    const state = review ? "needs_review" : e.definitiveFailure
      ? current.reward_id || current.payment_id ? "needs_review" : "failed"
      : "pending";
    await client.query(`UPDATE rewards_test_operations SET state=$1,error_code=$2,updated_at=now(),
      next_attempt_at=now()+interval '30 seconds' WHERE id=$3`,
      [state, e.code, op.id]);
  } finally {
    await client.query(`UPDATE rewards_test_operations SET lease_token=NULL,lease_expires_at=NULL,updated_at=now()
      WHERE id=$1 AND lease_token=$2`, [op.id, leaseToken]);
  }
  return (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1", [op.id])).rows[0];
}
export async function submitRewardsTestOperation(intent: RewardsTestIntent, actor: Actor) {
  requireConfigured();
  const ws = await workspace();
  if (intent.workspaceId && intent.workspaceId !== ws.id)
    throw new RewardsTestError("TEST_WORKSPACE_MISMATCH", "This saved request belongs to a different workspace and cannot be replayed here.", 409);
  if (!actor.deviceId && !intent.workspaceId) {
    const retired = await pool.query("SELECT id FROM rewards_test_workspaces WHERE retired_at IS NOT NULL LIMIT 1");
    if (retired.rowCount) throw new RewardsTestError("TEST_WORKSPACE_REQUIRED", "Refresh and confirm a new workspace-bound request. Old saved requests cannot cross migrations.", 409);
  }
  return withWorkspaceLock(ws.id, async client => {
    await checkDevice(client, actor.deviceId, ws.id);
    const fingerprint = requestFingerprint(intent);
    const key = intent.requestId.toLowerCase();
    let row = (await client.query("SELECT * FROM rewards_test_operations WHERE workspace_id=$1 AND request_key=$2 FOR UPDATE",
      [ws.id, key])).rows[0];
    if (row) {
      if (row.fingerprint !== fingerprint || actor.deviceId !== row.device_id && actor.deviceId !== null)
        throw new RewardsTestError("IDEMPOTENCY_CONFLICT", "This request ID is already bound to a different synthetic operation.", 409);
      if (row.state === "pending") row = await resume(client, row);
      return operationDto(row);
    }
    const unresolved = (await client.query(`SELECT id,state FROM rewards_test_operations
      WHERE workspace_id=$1 AND state IN ('pending','needs_review') ORDER BY created_at LIMIT 1`, [ws.id])).rows[0];
    if (unresolved) throw new RewardsTestError("TEST_OPERATION_UNRESOLVED",
      `Synthetic operation ${unresolved.id} is ${unresolved.state}. Resolve or reconcile that exact operation before starting another test.`, 409);
    const result = await client.query(`INSERT INTO rewards_test_operations(workspace_id,device_id,request_key,fingerprint,kind,amount_cents,tier_id)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [ws.id, actor.deviceId, key, fingerprint, intent.kind, intent.amountCents, intent.kind === "redeem" ? intent.rewardTierId : null]);
    row = await resume(client, result.rows[0]);
    return operationDto(row);
  });
}
export async function retryRewardsTestOperation(id: string, actor: Actor) {
  const ws = await workspace();
  return withWorkspaceLock(ws.id, async client => {
    await checkDevice(client, actor.deviceId, ws.id);
    const row = (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1 AND workspace_id=$2 FOR UPDATE",
      [id, ws.id])).rows[0];
    if (!row) throw new RewardsTestError("TEST_OPERATION_NOT_FOUND", "Synthetic operation not found.", 404);
    return operationDto(row.state === "pending" ? await resume(client, row) : row);
  });
}

// Resumes the exact persisted order/payment/reward idempotency keys after process restarts.
let resumeTimer: ReturnType<typeof setInterval> | undefined;
export function startRewardsTestRecovery() {
  if (resumeTimer || process.env.NODE_ENV === "test") return;
  resumeTimer = setInterval(() => void (async () => {
    try {
      const c = configuration();
      if (!c.enabled || c.missing.length) return;
      const ws = (await pool.query("SELECT id FROM rewards_test_workspaces WHERE key=$1 AND environment='sandbox' AND synthetic=true", [WORKSPACE_KEY])).rows[0];
      if (!ws) return;
      const expired = await pool.query(`UPDATE rewards_test_operations SET state='needs_review',error_code='OPERATION_REVIEW_REQUIRED',updated_at=now()
        WHERE workspace_id=$1 AND state='pending' AND (created_at < now()-interval '12 hours' OR attempts >= $2)`, [ws.id, maxAttempts]);
      if (expired.rowCount) return;
      const rows = (await pool.query(`SELECT id FROM rewards_test_operations WHERE workspace_id=$1 AND state='pending'
        AND next_attempt_at <= now() ORDER BY created_at LIMIT 5`, [ws.id])).rows;
      for (const candidate of rows) {
        try { await withWorkspaceLock(ws.id, async client => { const row = (await client.query("SELECT * FROM rewards_test_operations WHERE id=$1 FOR UPDATE", [candidate.id])).rows[0]; if (row?.state === "pending") await resume(client, row); }); }
        catch { /* another worker owns the workspace lock; the next pass retries */ }
      }
      await pool.query("DELETE FROM rewards_test_throttle WHERE expires_at < now()");
      await pool.query(`DELETE FROM rewards_test_pairings WHERE expires_at < now()-interval '1 day' AND consumed_at IS NOT NULL`);
    } catch { /* pending operations remain durable; a later tick resumes the same idempotency keys */ }
  })(), 30_000);
  resumeTimer.unref();
}
