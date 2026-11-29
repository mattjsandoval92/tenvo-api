import { SquareError } from "./provider";

/**
 * Short-lived, process-local cache for member Square Loyalty snapshots.
 *
 * - A snapshot is reused only for the same restaurant, member, seller and verified phone,
 *   and only while the restaurant's webhook cursor is unchanged, so any signed
 *   Square notification forces a fresh read on the next request.
 * - Concurrent requests for the same member share one Square read.
 * - When Square is rate limited or unavailable, the last confirmed snapshot (at
 *   most 15 minutes old) is returned marked `stale` with its original `syncedAt`.
 *   Nothing is ever synthesized.
 *
 * Eligibility is always checked by the caller before this cache is consulted.
 */
export const MEMBER_SNAPSHOT_FRESH_MS = 30_000;
export const MEMBER_SNAPSHOT_STALE_MAX_MS = 15 * 60_000;
const MAX_ENTRIES = 500;

type Snapshot = { dataStatus: "complete" | "partial"; retryAfterSeconds: number | null };
type Entry<T extends Snapshot> = {
  value?: T;
  cursor?: string;
  fetchedAt?: number;
  freshUntil?: number;
  inflight?: { cursor: string; promise: Promise<T> };
};
export type Freshness = "live" | "cached" | "stale";
export type CachedSnapshot<T> = { snapshot: T; cursor: string; freshness: Freshness; staleRetryAfterSeconds: number | null };

const entries = new Map<string, Entry<any>>();

/**
 * Keys bind the snapshot to the environment, restaurant, member, the connected
 * merchant and its authorization generation, and the verified phone. A
 * reconnect, a different seller or a phone change can never reuse an entry.
 */
export function memberSnapshotKey(
  environment: string,
  tenantId: string,
  memberId: string,
  seller: { merchantId: string; generation: number },
  phone: string,
) {
  return `${environment}:${tenantId}:${memberId}:${seller.merchantId}:${seller.generation}:${phone}`;
}

/** Drops every cached snapshot for one member (e.g. after enrollment). */
export function forgetMemberSnapshots(environment: string, tenantId: string, memberId: string) {
  const prefix = `${environment}:${tenantId}:${memberId}:`;
  for (const key of [...entries.keys()]) if (key.startsWith(prefix)) entries.delete(key);
}

export function clearMemberSnapshotCacheForTests() {
  entries.clear();
}

function remember<T extends Snapshot>(key: string, entry: Entry<T>) {
  entries.delete(key);
  entries.set(key, entry);
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
}

export async function readMemberSnapshot<T extends Snapshot>(
  key: string,
  cursor: string,
  load: () => Promise<T>,
  now: () => number = Date.now,
): Promise<CachedSnapshot<T>> {
  const entry: Entry<T> = entries.get(key) ?? {};
  if (entry.value && entry.cursor === cursor && entry.freshUntil !== undefined && now() < entry.freshUntil)
    return { snapshot: entry.value, cursor, freshness: "cached", staleRetryAfterSeconds: null };

  if (!entry.inflight || entry.inflight.cursor !== cursor) {
    const promise = load();
    entry.inflight = { cursor, promise };
    remember(key, entry);
    promise.then((value) => {
      const current = entries.get(key) as Entry<T> | undefined;
      if (!current || current.inflight?.promise !== promise) return;
      const fetchedAt = now();
      // Partial reads are retried only after Square's retry guidance.
      const holdMs = value.dataStatus === "partial"
        ? Math.max(5, value.retryAfterSeconds ?? 30) * 1000 : MEMBER_SNAPSHOT_FRESH_MS;
      remember(key, { value, cursor, fetchedAt, freshUntil: fetchedAt + holdMs });
    }, () => {
      const current = entries.get(key) as Entry<T> | undefined;
      if (current?.inflight?.promise === promise) delete current.inflight;
    });
  }
  const inflight = entry.inflight!;
  try {
    return { snapshot: await inflight.promise, cursor, freshness: "live", staleRetryAfterSeconds: null };
  } catch (error) {
    const transient = error instanceof SquareError && (error.reason === "rate_limited" || error.reason === "provider");
    const last = entries.get(key) as Entry<T> | undefined;
    if (transient && last?.value && last.cursor !== undefined && last.fetchedAt !== undefined
      && now() - last.fetchedAt <= MEMBER_SNAPSHOT_STALE_MAX_MS) {
      return {
        snapshot: last.value,
        cursor: last.cursor,
        freshness: "stale",
        staleRetryAfterSeconds: error.reason === "rate_limited" ? error.retryAfterSeconds : 30,
      };
    }
    throw error;
  }
}
