import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { pool, type PoolClient } from "@workspace/db";
import { configuration, requireConfigured, RewardsTestError } from "./provider";
import type { RewardsTestDevice, RewardsTestOperation } from "../../shared/rewards-test";

export const WORKSPACE_KEY = "tenvo-synthetic-square-rewards";
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const pairingPepper = () => process.env.SESSION_SECRET
  ?? (process.env.NODE_ENV === "production" ? "" : "development-only-session-secret");
export const pairingDigest = (value: string) => {
  const secret = pairingPepper();
  if (!secret) throw new RewardsTestError("PAIRING_UNAVAILABLE", "Pairing is temporarily unavailable.", 503);
  return createHmac("sha256", secret).update("tenvo-rewards-test-pairing-v1\0").update(value).digest("hex");
};
export function normalizePairingCode(value: string): { canonical: string; legacy: boolean } | null {
  const trimmed = value.trim();
  if (/^\d{6}$/.test(trimmed)) return { canonical: trimmed, legacy: false };
  if (/^\d{3} \d{3}$/.test(trimmed)) return { canonical: trimmed.replace(" ", ""), legacy: false };
  if (/^[A-Fa-f0-9]{24}$/.test(trimmed)) return { canonical: trimmed.toUpperCase(), legacy: true };
  return null;
}
const formatPairingCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
export type Actor = { deviceId: string | null; workspaceId?: string };
export async function workspace(requireReady = true, expectedId?: string) {
  const c = requireConfigured();
  const row = (await pool.query("SELECT * FROM rewards_test_workspaces WHERE key=$1", [WORKSPACE_KEY])).rows[0];
  if (expectedId && row?.id !== expectedId)
    throw new RewardsTestError("TEST_DEVICE_EXPIRED_OR_REVOKED", "This device belongs to a retired workspace. Pair again.", 401);
  if (!row && requireReady)
    throw new RewardsTestError("TEST_WORKSPACE_NOT_READY", "Prepare the isolated synthetic workspace before pairing or testing.", 409);
  if (!row) return null;
  if (requireReady && (!row.account_id || !row.customer_id))
    throw new RewardsTestError("TEST_WORKSPACE_NOT_READY", "Prepare the isolated synthetic workspace before pairing or testing.", 409);
  if (row.environment !== "sandbox" || row.synthetic !== true || row.merchant_id !== c.merchantId || row.location_id !== c.locationId)
    throw new RewardsTestError("TEST_WORKSPACE_MISMATCH", "Test workspace binding does not match the isolated sandbox configuration.", 409);
  return row;
}
export async function withWorkspaceLock<T>(id: string, run: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  let locked = false;
  try {
    locked = (await client.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked", ["rewards-test:" + id])).rows[0].locked;
    if (!locked) throw new RewardsTestError("TEST_OPERATION_BUSY", "Another synthetic operation is running. Retry this same operation shortly.", 409);
    const active = await client.query(`SELECT id FROM rewards_test_workspaces
      WHERE id=$1 AND key=$2 AND retired_at IS NULL AND environment='sandbox' AND synthetic=true`, [id, WORKSPACE_KEY]);
    if (!active.rowCount) throw new RewardsTestError("TEST_WORKSPACE_RETIRED", "This synthetic workspace was retired. Refresh and pair again.", 409);
    return await run(client);
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", ["rewards-test:" + id]);
    client.release();
  }
}
export const operationDto = (row: any): RewardsTestOperation => ({
  id: row.id, requestId: row.request_key, kind: row.kind, state: row.state, synthetic: true, amountCents: row.amount_cents,
  currency: "USD", rewardTierId: row.tier_id, orderId: row.order_id, paymentId: row.payment_id, rewardId: row.reward_id,
  errorCode: row.error_code, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
});
export const deviceDto = (row: any): RewardsTestDevice => ({
  id: row.id, name: row.name, expiresAt: new Date(row.expires_at).toISOString(),
  revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null, createdAt: new Date(row.created_at).toISOString(),
});
export async function createPairing(name: string, minutes: number, adminId: string, codeFactory = () =>
  randomInt(0, 1_000_000).toString().padStart(6, "0")) {
  const ws = await workspace();
  for (let attempt = 0; attempt < 32; attempt++) {
    const code = codeFactory();
    if (!/^\d{6}$/.test(code))
      throw new RewardsTestError("PAIRING_CODE_INVALID", "Pairing code generation failed. Try again.", 503);
    const row = (await pool.query(`INSERT INTO rewards_test_pairings(workspace_id,code_hash,name,created_by,device_minutes,expires_at)
      SELECT id,$2,$3,$4,$5,now()+interval '10 minutes' FROM rewards_test_workspaces
      WHERE id=$1 AND key='tenvo-synthetic-square-rewards' AND retired_at IS NULL
      ON CONFLICT (code_hash) DO NOTHING RETURNING id,expires_at`,
      [ws.id, pairingDigest(code), name, adminId, minutes])).rows[0];
    if (row) return {
      id: row.id, code: formatPairingCode(code), expiresAt: new Date(row.expires_at).toISOString(),
      deviceExpiresInMinutes: minutes,
    };
  }
  throw new RewardsTestError("PAIRING_CODE_UNAVAILABLE", "Could not create a unique pairing code. Try again.", 503);
}
export async function throttle(key: string, maximum: number, minutes = 10) {
  const bucket = digest(`${key}:${Math.floor(Date.now() / (minutes * 60000))}`);
  const count = (await pool.query(`INSERT INTO rewards_test_throttle(bucket,count,expires_at) VALUES($1,1,now()+($2*interval '1 minute'))
    ON CONFLICT(bucket) DO UPDATE SET count=rewards_test_throttle.count+1 RETURNING count`, [bucket, minutes])).rows[0].count;
  if (count > maximum) throw new RewardsTestError("TEST_RATE_LIMITED", "Too many test requests. Wait before trying again.", 429);
}
export async function claimPairing(code: string, name: string) {
  const normalized = normalizePairingCode(code);
  if (!normalized)
    throw new RewardsTestError("PAIRING_INVALID", "Pairing code is expired, used or invalid. Ask a platform administrator for a new code.", 401);
  const ws = await workspace();
  const codeHash = normalized.legacy ? digest(normalized.canonical) : pairingDigest(normalized.canonical);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const active = await client.query(`SELECT id FROM rewards_test_workspaces WHERE id=$1 AND key=$2
      AND retired_at IS NULL FOR UPDATE`, [ws.id, WORKSPACE_KEY]);
    if (!active.rowCount) throw new RewardsTestError("PAIRING_INVALID", "This workspace was retired. Ask for a new pairing code.", 401);
    const pairing = (await client.query(`SELECT * FROM rewards_test_pairings WHERE code_hash=$1 AND workspace_id=$2
      AND consumed_at IS NULL AND expires_at>now() FOR UPDATE`, [codeHash, ws.id])).rows[0];
    if (!pairing) throw new RewardsTestError("PAIRING_INVALID", "Pairing code is expired, used or invalid. Ask a platform administrator for a new code.", 401);
    const token = "rtest_" + randomBytes(32).toString("base64url");
    const device = (await client.query(`INSERT INTO rewards_test_devices(workspace_id,token_hash,name,expires_at)
      VALUES($1,$2,$3,now()+($4*interval '1 minute')) RETURNING *`, [ws.id, digest(token), name, pairing.device_minutes])).rows[0];
    await client.query("UPDATE rewards_test_pairings SET consumed_at=now() WHERE id=$1", [pairing.id]);
    await client.query("COMMIT");
    return { deviceToken: token, deviceId: device.id, expiresAt: new Date(device.expires_at).toISOString(),
      scope: "synthetic_rewards_test_only", workspaceId: ws.id, environment: "sandbox" };
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
export async function authenticateDevice(header: string | undefined): Promise<Actor> {
  requireConfigured();
  const match = /^Bearer (rtest_[A-Za-z0-9_-]{43})$/.exec(header ?? "");
  if (!match) throw new RewardsTestError("TEST_DEVICE_AUTH_REQUIRED", "An unexpired paired test device is required.", 401);
  const activeToken = await pool.query(`SELECT d.id FROM rewards_test_devices d
    JOIN rewards_test_workspaces w ON w.id=d.workspace_id
    WHERE d.token_hash=$1 AND d.revoked_at IS NULL AND d.expires_at>now()
      AND w.key=$2 AND w.retired_at IS NULL`, [digest(match[1]), WORKSPACE_KEY]);
  if (!activeToken.rowCount) throw new RewardsTestError("TEST_DEVICE_EXPIRED_OR_REVOKED", "The test device is expired or revoked. Pair again through a platform administrator.", 401);
  const ws = await workspace();
  const device = (await pool.query(`SELECT id,expires_at,revoked_at FROM rewards_test_devices WHERE token_hash=$1 AND workspace_id=$2`,
    [digest(match[1]), ws.id])).rows[0];
  if (!device || device.revoked_at || +new Date(device.expires_at) <= Date.now())
    throw new RewardsTestError("TEST_DEVICE_EXPIRED_OR_REVOKED", "The test device is expired or revoked. Pair again through a platform administrator.", 401);
  return { deviceId: device.id, workspaceId: ws.id };
}
export async function revokeDevice(id: string) {
  const ws = await workspace();
  const result = await pool.query("UPDATE rewards_test_devices SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND workspace_id=$2 RETURNING id", [id, ws.id]);
  if (!result.rowCount) throw new RewardsTestError("TEST_DEVICE_NOT_FOUND", "Test device not found.", 404);
  return { revoked: true };
}
export async function readOperation(id: string, actor: Actor) {
  const ws = await workspace(true, actor.workspaceId);
  // All paired devices share only their one sandbox workspace's synthetic order ledger.
  void actor;
  const row = (await pool.query("SELECT * FROM rewards_test_operations WHERE id=$1 AND workspace_id=$2",
    [id, ws.id])).rows[0];
  if (!row) throw new RewardsTestError("TEST_OPERATION_NOT_FOUND", "Synthetic operation not found.", 404);
  return row;
}
export async function disconnectDevice(id: string) {
  const ws = await workspace();
  const result = await pool.query(`UPDATE rewards_test_devices SET revoked_at=COALESCE(revoked_at,now())
    WHERE id=$1 AND workspace_id=$2 AND revoked_at IS NULL RETURNING id`, [id, ws.id]);
  if (!result.rowCount) throw new RewardsTestError("TEST_DEVICE_NOT_FOUND", "Test device not found or already disconnected.", 404);
  return { disconnected: true };
}
export function statusBase() {
  const c = configuration();
  return { enabled: c.enabled, configured: !c.missing.length, storageReady: true, ready: false,
    setupNeeded: c.missing, workspace: null, points: null, tiers: [], activity: [], operations: [], eventCursor: "0" };
}
