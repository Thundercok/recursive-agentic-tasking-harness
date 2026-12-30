import { isStubModeEnabled } from './stubMode.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/** Entries kept at most; past it the oldest go first. Keys carry user input (project, chat, search text). */
export const MAX_CACHE_ENTRIES = 256;

/**
 * What a chat's turns show: the line, boards, transcripts, status and vitals, next actions and archive lists. A
 * route that rewrites a chat without touching code (/trim, /handoff, a /tree answer or cancel) drops these; one that
 * runs an agent or rat's CLI may change any file, the repo graph too, and drops everything.
 */
export const CHAT_VIEW_KEYS = ['line:', 'board:', 'chat:', 'rat-core-status', 'rat-vitals', 'next:', 'archive:'] as const;

export class RatReadCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  /** Loads that started before their key was dropped: they answer their callers but are not kept. */
  private readonly stale = new WeakSet<Promise<unknown>>();
  private epoch = 0;

  private readonly maxEntries: number;

  constructor(maxEntries = MAX_CACHE_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  private makeKey(key: string): string {
    return `${isStubModeEnabled() ? 'stub' : 'live'}:${key}`;
  }

  /** Entries held now, expired ones included until they are read or pushed out. */
  get size(): number {
    return this.entries.size;
  }

  /**
   * Returns a cached successful read within `ttlMs`, deduplicating concurrent
   * in-flight requests for the same key. Values for which `shouldCache` returns
   * false (e.g. failed bridge reads) are returned to callers without caching.
   */
  async getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    shouldCache: (value: T) => boolean = () => true
  ): Promise<T> {
    const fullKey = this.makeKey(key);
    const now = Date.now();
    const hit = this.entries.get(fullKey);
    if (hit && hit.expiresAt > now) {
      return hit.value as T;
    }
    if (hit) this.entries.delete(fullKey);

    const existing = this.inflight.get(fullKey);
    if (existing) {
      return (await existing) as T;
    }

    const startEpoch = this.epoch;
    const promise: Promise<T> = loader()
      .then((value) => {
        if (this.epoch === startEpoch && !this.stale.has(promise) && ttlMs > 0 && shouldCache(value)) {
          this.store(fullKey, { value, expiresAt: Date.now() + ttlMs });
        }
        return value;
      })
      .finally(() => {
        if (this.inflight.get(fullKey) === promise) {
          this.inflight.delete(fullKey);
        }
      });

    this.inflight.set(fullKey, promise);
    return await promise;
  }

  private store(fullKey: string, entry: CacheEntry<unknown>): void {
    this.entries.delete(fullKey); // re-inserted last: Map order is the eviction order
    this.entries.set(fullKey, entry);
    if (this.entries.size <= this.maxEntries) return;
    const now = Date.now();
    for (const [k, e] of this.entries) {
      if (e.expiresAt <= now) this.entries.delete(k);
    }
    for (const k of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries) break;
      this.entries.delete(k);
    }
  }

  /** Drop the entries, and the loads under way, whose key starts with one of `prefixes`. */
  invalidate(prefixes: readonly string[]): void {
    const hits = (fullKey: string) => {
      const key = fullKey.slice(fullKey.indexOf(':') + 1);
      return prefixes.some((p) => key.startsWith(p));
    };
    for (const k of [...this.entries.keys()]) {
      if (hits(k)) this.entries.delete(k);
    }
    for (const [k, p] of [...this.inflight]) {
      if (hits(k)) {
        this.stale.add(p);
        this.inflight.delete(k);
      }
    }
  }

  invalidateAll(): void {
    this.epoch += 1;
    this.entries.clear();
    this.inflight.clear();
  }
}

/**
 * Drop `prefixes` (everything when omitted) now and again when the response ends: a write lands when its Python
 * process ends, and a read made while it ran would otherwise keep the old view for its whole TTL (1.2–8 s).
 */
export function invalidateAround(
  cache: RatReadCache,
  res: { on(event: 'close', fn: () => void): unknown },
  prefixes?: readonly string[]
): void {
  const drop = () => (prefixes ? cache.invalidate(prefixes) : cache.invalidateAll());
  drop();
  res.on('close', drop);
}

const cachesByExecutor = new WeakMap<object, RatReadCache>();

export function getRatReadCache(executors: object): RatReadCache {
  let cache = cachesByExecutor.get(executors);
  if (!cache) {
    cache = new RatReadCache();
    cachesByExecutor.set(executors, cache);
  }
  return cache;
}
