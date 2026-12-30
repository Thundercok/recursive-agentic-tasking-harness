import { isStubModeEnabled } from './stubMode.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class RatReadCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private epoch = 0;

  private makeKey(key: string): string {
    return `${isStubModeEnabled() ? 'stub' : 'live'}:${key}`;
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

    const existing = this.inflight.get(fullKey);
    if (existing) {
      return (await existing) as T;
    }

    const startEpoch = this.epoch;
    const promise = loader()
      .then((value) => {
        if (this.epoch === startEpoch && ttlMs > 0 && shouldCache(value)) {
          this.entries.set(fullKey, {
            value,
            expiresAt: Date.now() + ttlMs,
          });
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

  invalidateAll(): void {
    this.epoch += 1;
    this.entries.clear();
    this.inflight.clear();
  }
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
