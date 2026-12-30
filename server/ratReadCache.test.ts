import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RatReadCache, getRatReadCache } from './ratReadCache.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('RatReadCache', () => {
  it('deduplicates concurrent in-flight calls (singleflight)', async () => {
    const cache = new RatReadCache();
    let calls = 0;
    const loader = async () => {
      calls += 1;
      await sleep(30);
      return { ok: true, count: calls };
    };

    const results = await Promise.all([
      cache.getOrLoad('status', 5_000, loader),
      cache.getOrLoad('status', 5_000, loader),
      cache.getOrLoad('status', 5_000, loader),
      cache.getOrLoad('status', 5_000, loader),
      cache.getOrLoad('status', 5_000, loader),
    ]);

    assert.equal(calls, 1);
    for (const r of results) {
      assert.deepEqual(r, { ok: true, count: 1 });
    }
  });

  it('serves cached values within TTL, reloads after expiry, and respects shouldCache', async () => {
    const cache = new RatReadCache();
    let calls = 0;

    const first = await cache.getOrLoad('ttl-key', 40, async () => {
      calls += 1;
      return `v${calls}`;
    });
    const second = await cache.getOrLoad('ttl-key', 40, async () => {
      calls += 1;
      return `v${calls}`;
    });
    assert.equal(first, 'v1');
    assert.equal(second, 'v1');
    assert.equal(calls, 1);

    await sleep(55);
    const third = await cache.getOrLoad('ttl-key', 40, async () => {
      calls += 1;
      return `v${calls}`;
    });
    assert.equal(third, 'v2');
    assert.equal(calls, 2);

    // shouldCache returning false must not populate cache
    let badCalls = 0;
    const bad1 = await cache.getOrLoad(
      'uncached',
      5_000,
      async () => {
        badCalls += 1;
        return { ok: false, attempt: badCalls };
      },
      (v) => v.ok
    );
    const bad2 = await cache.getOrLoad(
      'uncached',
      5_000,
      async () => {
        badCalls += 1;
        return { ok: false, attempt: badCalls };
      },
      (v) => v.ok
    );
    assert.equal(badCalls, 2);
    assert.equal(bad1.attempt, 1);
    assert.equal(bad2.attempt, 2);
  });

  it('prevents stale in-flight loaders from writing after invalidateAll() (epoch guard)', async () => {
    const cache = new RatReadCache();
    let resolveSlow!: (v: string) => void;
    let loaderCalls = 0;

    const slowPromise = cache.getOrLoad('epoch-key', 10_000, () => {
      loaderCalls += 1;
      return new Promise<string>((resolve) => {
        resolveSlow = resolve;
      });
    });

    // Invalidate while the slow loader is still in flight
    cache.invalidateAll();

    // Start a fresh request after invalidation; must invoke loader again
    const freshVal = await cache.getOrLoad('epoch-key', 10_000, async () => {
      loaderCalls += 1;
      return 'fresh';
    });
    assert.equal(freshVal, 'fresh');
    assert.equal(loaderCalls, 2);

    // Resolve the stale slow loader; it must NOT overwrite the cached 'fresh' value
    resolveSlow('stale');
    assert.equal(await slowPromise, 'stale');

    const after = await cache.getOrLoad('epoch-key', 10_000, async () => {
      loaderCalls += 1;
      return 'unexpected';
    });
    assert.equal(after, 'fresh');
    assert.equal(loaderCalls, 2);
  });

  it('isolates caches per executor object and between stub/live modes', async () => {
    const execA = { name: 'A' };
    const execB = { name: 'B' };
    const cacheA = getRatReadCache(execA);
    const cacheB = getRatReadCache(execB);
    assert.equal(cacheA, getRatReadCache(execA));
    assert.notEqual(cacheA, cacheB);

    const aVal = await cacheA.getOrLoad('same-key', 5_000, async () => 'from-A');
    const bVal = await cacheB.getOrLoad('same-key', 5_000, async () => 'from-B');
    assert.equal(aVal, 'from-A');
    assert.equal(bVal, 'from-B');

    const prevEnv = process.env.RAT_STUB_MODE;
    try {
      const modeCache = new RatReadCache();
      process.env.RAT_STUB_MODE = '0';
      const liveVal = await modeCache.getOrLoad('mode-key', 5_000, async () => 'live-data');
      process.env.RAT_STUB_MODE = '1';
      const stubVal = await modeCache.getOrLoad('mode-key', 5_000, async () => 'stub-data');
      process.env.RAT_STUB_MODE = '0';
      const liveAgain = await modeCache.getOrLoad('mode-key', 5_000, async () => 'wrong-live');
      process.env.RAT_STUB_MODE = '1';
      const stubAgain = await modeCache.getOrLoad('mode-key', 5_000, async () => 'wrong-stub');

      assert.equal(liveVal, 'live-data');
      assert.equal(stubVal, 'stub-data');
      assert.equal(liveAgain, 'live-data');
      assert.equal(stubAgain, 'stub-data');
    } finally {
      if (prevEnv === undefined) delete process.env.RAT_STUB_MODE;
      else process.env.RAT_STUB_MODE = prevEnv;
    }
  });
});
