import { createHmac } from "node:crypto";
import { pool, type PoolClient } from "@workspace/db";
import { logger } from "../../lib/logger";
import { configured, SquareError, type SquareConfig, type SquareEnvironment } from "./provider";
import { connectedSeller, searchLoyaltyAccountsByPhone, type SquareSellerBinding } from "./loyalty";
import { accountWebhookCursor, merchantWebhookCursor } from "./webhooks";

/**
 * Shared, Square-confirmed Loyalty balances for the member app and the owner
 * dashboard on every API instance.
 *
 * - One row per environment, restaurant, merchant, authorization generation,
 *   program and keyed phone digest (square_loyalty_snapshots). A reconnect,
 *   another seller, program or phone never reuses a row.
 * - A row is served as `cached` only while no newer account-, program- or
 *   restaurant-scope webhook has arrived and it is under 30 seconds old.
 * - Only one request at a time (across instances, via a Postgres advisory lock)
 *   reads Square for the same key; the others wait briefly and reuse its result.
 * - Refreshes of the same key are at least 2 seconds apart, so a burst of
 *   notifications causes one read, not one per notification.
 * - The balance read is a single account search. One in-place retry is made
 *   only when Square asks for a wait of 3 seconds or less.
 * - On a Square rate limit or temporary failure, the last confirmed row (at most
 *   15 minutes old) is returned as `stale` with its original confirmation time.
 *   Nothing is ever synthesized.
 * - The stored connection (status, merchant, generation, app, permissions,
 *   expiry) is checked on every read, cached or not. Authorization or permission
 *   failures delete the restaurant's rows for that environment.
 */
export const BALANCE_FRESH_MS = 30_000;
export const BALANCE_STALE_MAX_MS = 15 * 60_000;
export const BALANCE_MIN_REFRESH_MS = 2_000;
const LOCK_WAIT_MS = 6_000;
const LOCK_POLL_MS = 200;
const INLINE_RETRY_MAX_SECONDS = 3;
/** How long a "no Square account for this phone" answer is reused, like a found balance. */
export const NOT_FOUND_HOLD_MS = BALANCE_FRESH_MS;
const NOT_FOUND_MAX_ENTRIES = 5_000;

export type BalanceFreshness = "live" | "cached" | "stale";
export type ConfirmedAccount = {
  id: string;
  balance: number;
  lifetimePoints: number | null;
  expiringPointDeadlines: { expiresAt: string | null; points: number | null }[];
  customerId: string | null;
};
export type ConfirmedBalance = {
  account: ConfirmedAccount;
  seller: { merchantId: string; generation: number; programId: string };
  permissions: string[];
  selectedLocationIds: string[];
  freshness: BalanceFreshness;
  confirmedAt: Date;
  cursor: bigint;
  /** Set when `stale`: when to try again. */
  retryAfterSeconds: number | null;
};

type StoredRow = {
  programId: string;
  account: ConfirmedAccount;
  cursor: bigint;
  confirmedAt: Date;
};

// Process-local: each instance asks Square at most once per hold for a phone
// with no loyalty account, instead of once per app refresh.
const notFoundUntil = new Map<string, number>();
const notFoundKey = (environment: string, tenantId: string, merchantId: string, generation: number, digest: string) =>
  `${environment}|${tenantId}|${merchantId}|${generation}|${digest}`;
function rememberNotFound(key: string) {
  notFoundUntil.delete(key);
  notFoundUntil.set(key, Date.now() + NOT_FOUND_HOLD_MS);
  while (notFoundUntil.size > NOT_FOUND_MAX_ENTRIES) notFoundUntil.delete(notFoundUntil.keys().next().value!);
}
function heldNotFound(key: string) {
  const until = notFoundUntil.get(key);
  if (until === undefined) return false;
  if (Date.now() < until) return true;
  notFoundUntil.delete(key);
  return false;
}
function forgetNotFound(match: (key: string) => boolean) {
  for (const key of [...notFoundUntil.keys()]) if (match(key)) notFoundUntil.delete(key);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const missingTable = (error: unknown) => (error as { code?: string })?.code === "42P01";

/** Keyed digest of the verified phone; never stored or logged in clear. */
export function snapshotPhoneDigest(config: SquareConfig, environment: SquareEnvironment, tenantId: string, phone: string) {
  return createHmac("sha256", Buffer.from(config.key, "hex"))
    .update(`square-loyalty-snapshot:${environment}:${tenantId}:${phone}`)
    .digest("base64url");
}

async function currentConnection(tenantId: string, environment: SquareEnvironment, expected?: SquareSellerBinding) {
  const row = (await pool.query(
    `SELECT status,merchant_id,generation,expires_at,application_id,permissions,selected_location_ids,loyalty
       FROM tenant_square_connections WHERE tenant_id=$1 AND environment=$2`,
    [tenantId, environment],
  )).rows[0];
  if (!row?.merchant_id || row.status !== "connected") throw new SquareError("authorization");
  if (!row.expires_at || new Date(row.expires_at).getTime() <= Date.now()) throw new SquareError("authorization");
  if (expected && (row.merchant_id !== expected.merchantId || Number(row.generation) !== expected.generation))
    throw new SquareError("authorization");
  const config = configured(environment);
  if (row.application_id !== config.appId) throw new SquareError("authorization");
  const permissions: string[] = Array.isArray(row.permissions) ? row.permissions : [];
  if (!permissions.includes("LOYALTY_READ")) throw new SquareError("permissions");
  const selectedLocationIds: string[] = Array.isArray(row.selected_location_ids)
    ? row.selected_location_ids.filter((id: unknown) => typeof id === "string") : [];
  if (!selectedLocationIds.length) throw new SquareError("invalid_selection");
  const programId = typeof row.loyalty?.programId === "string" ? row.loyalty.programId as string : null;
  return { config, merchantId: row.merchant_id as string, generation: Number(row.generation), permissions, selectedLocationIds, programId };
}

type Key = { environment: SquareEnvironment; tenantId: string; merchantId: string; generation: number; digest: string };

async function loadRow(key: Key, programId: string | null): Promise<StoredRow | null> {
  if (!programId) return null;
  try {
    const row = (await pool.query(
      `SELECT loyalty_account_id,balance,lifetime_points,expiring_point_deadlines,customer_id,
              event_cursor::text AS event_cursor,confirmed_at
         FROM square_loyalty_snapshots
        WHERE environment=$1 AND tenant_id=$2 AND merchant_id=$3 AND generation=$4 AND program_id=$5 AND phone_digest=$6`,
      [key.environment, key.tenantId, key.merchantId, key.generation, programId, key.digest],
    )).rows[0];
    if (!row) return null;
    return {
      programId,
      account: {
        id: row.loyalty_account_id,
        balance: row.balance,
        lifetimePoints: row.lifetime_points,
        expiringPointDeadlines: Array.isArray(row.expiring_point_deadlines) ? row.expiring_point_deadlines : [],
        customerId: row.customer_id,
      },
      cursor: BigInt(row.event_cursor),
      confirmedAt: new Date(row.confirmed_at),
    };
  } catch (error) {
    if (missingTable(error)) return null;
    throw error;
  }
}

async function storeRow(key: Key, programId: string, account: ConfirmedAccount, cursor: bigint, confirmedAt: Date) {
  try {
    await pool.query(
      `INSERT INTO square_loyalty_snapshots
         (environment,tenant_id,merchant_id,generation,program_id,phone_digest,loyalty_account_id,balance,lifetime_points,
          expiring_point_deadlines,customer_id,event_cursor,confirmed_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::bigint,$13,now())
       ON CONFLICT ON CONSTRAINT square_loyalty_snapshots_pk DO UPDATE SET
         loyalty_account_id=EXCLUDED.loyalty_account_id,balance=EXCLUDED.balance,lifetime_points=EXCLUDED.lifetime_points,
         expiring_point_deadlines=EXCLUDED.expiring_point_deadlines,customer_id=EXCLUDED.customer_id,
         event_cursor=EXCLUDED.event_cursor,confirmed_at=EXCLUDED.confirmed_at,updated_at=now()
       WHERE square_loyalty_snapshots.confirmed_at<=EXCLUDED.confirmed_at`,
      [key.environment, key.tenantId, key.merchantId, key.generation, programId, key.digest, account.id, account.balance,
        account.lifetimePoints, JSON.stringify(account.expiringPointDeadlines), account.customerId, cursor.toString(), confirmedAt],
    );
  } catch (error) {
    if (!missingTable(error)) throw error;
  }
}

async function deleteRows(where: string, params: unknown[]) {
  try {
    await pool.query(`DELETE FROM square_loyalty_snapshots WHERE ${where}`, params);
  } catch (error) {
    if (!missingTable(error)) throw error;
  }
}

/** Drops every stored balance for one restaurant and environment (disconnect, reconnect, revoked access). */
export async function forgetBalanceSnapshots(environment: SquareEnvironment, tenantId: string) {
  forgetNotFound((key) => key.startsWith(`${environment}|${tenantId}|`));
  await deleteRows("tenant_id=$1 AND environment=$2", [tenantId, environment]);
}

/** Drops stored balances for one phone at a restaurant (e.g. after an in-app enrollment). */
export async function forgetPhoneBalanceSnapshots(environment: SquareEnvironment, tenantId: string, phone: string) {
  const digest = snapshotPhoneDigest(configured(environment), environment, tenantId, phone);
  forgetNotFound((key) => key.startsWith(`${environment}|${tenantId}|`) && key.endsWith(`|${digest}`));
  await deleteRows("tenant_id=$1 AND environment=$2 AND phone_digest=$3", [tenantId, environment, digest]);
}

export async function clearBalanceSnapshotsForTests() {
  notFoundUntil.clear();
  await deleteRows("true", []);
}

/** Session advisory lock on a dedicated connection; null when another request holds it. */
async function tryLock(lockName: string): Promise<PoolClient | null> {
  const client = await pool.connect();
  try {
    const got = (await client.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS got", [lockName])).rows[0]?.got;
    if (got) return client;
    client.release();
    return null;
  } catch (error) {
    client.release(true);
    throw error;
  }
}

async function unlock(client: PoolClient, lockName: string) {
  try {
    await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [lockName]);
    client.release();
  } catch {
    // Destroying the connection always ends its session lock.
    client.release(true);
  }
}

async function searchAccount(seller: Awaited<ReturnType<typeof connectedSeller>>, phone: string): Promise<ConfirmedAccount> {
  for (let attempt = 0; ; attempt++) {
    try {
      const search = await searchLoyaltyAccountsByPhone(seller.config, seller.token, seller.programId, phone);
      // A partial search never counts as "not found".
      if (!search.complete) throw new SquareError("provider");
      if (!search.matches.length) throw new SquareError("not_found");
      if (search.matches.length > 1) throw new SquareError("ambiguous_customer");
      const account = search.matches[0];
      // The search returns the full account; its balance is the confirmed balance.
      if (!Number.isSafeInteger(account.balance)) throw new SquareError("provider");
      return {
        id: account.id,
        balance: account.balance,
        lifetimePoints: Number.isSafeInteger(account.lifetime_points) ? account.lifetime_points : null,
        expiringPointDeadlines: Array.isArray(account.expiring_point_deadlines)
          ? account.expiring_point_deadlines.slice(0, 20).map((deadline: any) => ({
            expiresAt: typeof deadline?.expires_at === "string" ? deadline.expires_at.slice(0, 40) : null,
            points: Number.isSafeInteger(deadline?.points) ? deadline.points : null,
          }))
          : [],
        customerId: typeof account.customer_id === "string" && account.customer_id.length <= 191 ? account.customer_id : null,
      };
    } catch (error) {
      const wait = error instanceof SquareError && error.reason === "rate_limited" ? error.retryAfterSeconds : null;
      if (attempt === 0 && wait !== null && wait <= INLINE_RETRY_MAX_SECONDS) {
        await sleep(wait * 1000);
        continue;
      }
      throw error;
    }
  }
}

/**
 * The member's Square-confirmed balance, from the shared store when it is
 * current, otherwise from one coordinated Square read.
 */
export async function readConfirmedBalance(
  tenantId: string,
  environment: SquareEnvironment,
  phone: string,
  expected?: SquareSellerBinding,
): Promise<ConfirmedBalance> {
  const connection = await currentConnection(tenantId, environment, expected);
  const key: Key = {
    environment, tenantId, merchantId: connection.merchantId, generation: connection.generation,
    digest: snapshotPhoneDigest(connection.config, environment, tenantId, phone),
  };
  const lockName = `square-balance:${environment}:${tenantId}:${key.merchantId}:${key.generation}:${key.digest}`;
  const missKey = notFoundKey(environment, tenantId, key.merchantId, key.generation, key.digest);
  if (heldNotFound(missKey)) throw new SquareError("not_found");
  const result = (row: StoredRow, freshness: BalanceFreshness, retryAfterSeconds: number | null = null): ConfirmedBalance => ({
    account: row.account,
    seller: { merchantId: key.merchantId, generation: key.generation, programId: row.programId },
    permissions: connection.permissions,
    selectedLocationIds: connection.selectedLocationIds,
    freshness,
    confirmedAt: row.confirmedAt,
    cursor: row.cursor,
    retryAfterSeconds,
  });
  const current = async () => {
    const row = await loadRow(key, connection.programId);
    if (!row) return { row: null, fresh: false };
    const latest = await accountWebhookCursor(tenantId, environment, key.merchantId, row.account.id);
    return { row, fresh: row.cursor === latest && Date.now() - row.confirmedAt.getTime() < BALANCE_FRESH_MS };
  };
  const usableStale = (row: StoredRow | null): row is StoredRow =>
    !!row && Date.now() - row.confirmedAt.getTime() <= BALANCE_STALE_MAX_MS;

  let state = await current();
  if (state.row && state.fresh) return result(state.row, "cached");

  // Single flight across instances: wait for a concurrent read of the same key and reuse it.
  const deadline = Date.now() + LOCK_WAIT_MS;
  let client: PoolClient | null = null;
  for (;;) {
    client = await tryLock(lockName);
    if (client || Date.now() >= deadline) break;
    await sleep(LOCK_POLL_MS);
    state = await current();
    if (state.row && state.fresh) return result(state.row, "cached");
  }
  if (!client) {
    if (usableStale(state.row)) return result(state.row, "stale", 2);
    throw new SquareError("provider");
  }

  try {
    state = await current();
    if (state.row && state.fresh) return result(state.row, "cached");
    // Space refreshes of the same key so a burst of notifications causes one read.
    if (state.row) {
      const wait = BALANCE_MIN_REFRESH_MS - (Date.now() - state.row.confirmedAt.getTime());
      if (wait > 0) await sleep(wait);
    }
    try {
      const seller = await connectedSeller(tenantId, environment,
        { merchantId: connection.merchantId, generation: connection.generation });
      const before = await merchantWebhookCursor(tenantId, environment, seller.merchantId);
      const account = await searchAccount(seller, phone);
      const cursor = await accountWebhookCursor(tenantId, environment, seller.merchantId, account.id, before);
      const confirmedAt = new Date();
      await storeRow(key, seller.programId, account, cursor, confirmedAt);
      return result({ programId: seller.programId, account, cursor, confirmedAt }, "live");
    } catch (error) {
      const reason = error instanceof SquareError ? error.reason : null;
      if ((reason === "rate_limited" || reason === "provider") && usableStale(state.row))
        return result(state.row, "stale",
          reason === "rate_limited" ? (error as SquareError).retryAfterSeconds ?? 30 : 30);
      if (reason === "authorization" || reason === "permissions")
        await forgetBalanceSnapshots(environment, tenantId).catch(() => undefined);
      if (reason === "not_found") rememberNotFound(missKey);
      if ((reason === "not_found" || reason === "ambiguous_customer") && state.row)
        await deleteRows(
          "environment=$1 AND tenant_id=$2 AND merchant_id=$3 AND generation=$4 AND phone_digest=$5",
          [environment, tenantId, key.merchantId, key.generation, key.digest],
        ).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    if (!(error instanceof SquareError))
      logger.warn({ operation: "square_balance_store", environment,
        errorType: error instanceof Error ? error.name : typeof error }, "Square balance store read failed");
    throw error;
  } finally {
    await unlock(client, lockName);
  }
}
