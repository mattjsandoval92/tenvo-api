/**
 * Small process-local cache for optional Square data (program details and
 * account history). Balances never live here; they are shared across
 * instances by the balance store.
 *
 * - A value is reused only for the same key and version (a webhook cursor) and
 *   only until its hold time ends.
 * - Concurrent loads of the same key and version share one Square read.
 * - A failed load stores nothing; callers decide how to present the gap.
 */
type Entry<T> = {
  value?: T;
  version?: string;
  storedAt?: number;
  freshUntil?: number;
  inflight?: { version: string; promise: Promise<T> };
};

const caches: VersionedCache<any>[] = [];

export class VersionedCache<T> {
  private entries = new Map<string, Entry<T>>();
  constructor(private readonly maxEntries: number) {
    caches.push(this);
  }

  /** Last stored value for a key, whatever its version or age. */
  peek(key: string): { value: T; version: string; storedAt: number } | null {
    const entry = this.entries.get(key);
    return entry?.value !== undefined && entry.version !== undefined && entry.storedAt !== undefined
      ? { value: entry.value, version: entry.version, storedAt: entry.storedAt }
      : null;
  }

  async read(key: string, version: string, load: () => Promise<T>, holdMs: (value: T) => number) {
    const entry: Entry<T> = this.entries.get(key) ?? {};
    if (entry.value !== undefined && entry.version === version && entry.freshUntil !== undefined && Date.now() < entry.freshUntil)
      return { value: entry.value, reused: true };
    if (entry.inflight?.version === version) return { value: await entry.inflight.promise, reused: true };
    const promise = load();
    entry.inflight = { version, promise };
    this.remember(key, entry);
    try {
      const value = await promise;
      const current = this.entries.get(key);
      if (current?.inflight?.promise === promise) {
        const storedAt = Date.now();
        this.remember(key, { value, version, storedAt, freshUntil: storedAt + holdMs(value) });
      }
      return { value, reused: false };
    } catch (error) {
      const current = this.entries.get(key);
      if (current?.inflight?.promise === promise) delete current.inflight;
      throw error;
    }
  }

  forgetWhere(match: (key: string) => boolean) {
    for (const key of [...this.entries.keys()]) if (match(key)) this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
  }

  private remember(key: string, entry: Entry<T>) {
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
  }
}

/** Drops optional-data entries for one restaurant and environment (e.g. after a reconnect). */
export function forgetSquareReadCaches(environment: string, tenantId: string) {
  const prefix = `${environment}|${tenantId}|`;
  for (const cache of caches) cache.forgetWhere((key) => key.startsWith(prefix));
}

export function clearSquareReadCachesForTests() {
  for (const cache of caches) cache.clear();
}
