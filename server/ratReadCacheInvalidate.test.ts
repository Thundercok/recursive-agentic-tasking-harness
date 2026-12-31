import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { RatReadCache, getRatReadCache, invalidateAround } from './ratReadCache.ts';
import { registerRatCoreRoutes } from './ratCoreBridge.ts';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';

// Execution and tree routes wrote without dropping the cached reads: the Desk showed the old line, board and status
// for up to 1.2–8 s after a turn, /trim or /undo. And the cache had no bound: every project, chat and search text
// added an entry that stayed.

test('invalidate drops only the keys it names, and a load under way is not kept', async () => {
  const cache = new RatReadCache();
  await cache.getOrLoad('line:0:3', 60_000, async () => 'old line');
  await cache.getOrLoad('repo-graph:p:', 60_000, async () => 'graph');
  let release!: (v: string) => void;
  const slow = cache.getOrLoad('board:0:p', 60_000, () => new Promise<string>((r) => (release = r)));
  cache.invalidate(['line:', 'board:']);
  release('board read before the write');
  assert.equal(await slow, 'board read before the write');
  assert.equal(await cache.getOrLoad('line:0:3', 60_000, async () => 'new line'), 'new line');
  assert.equal(await cache.getOrLoad('board:0:p', 60_000, async () => 'new board'), 'new board');
  assert.equal(await cache.getOrLoad('repo-graph:p:', 60_000, async () => 'reloaded'), 'graph');
});

test('the cache keeps at most its bound, dropping the oldest first', async () => {
  const cache = new RatReadCache(3);
  for (const k of ['a', 'b', 'c', 'd']) await cache.getOrLoad(k, 60_000, async () => k);
  assert.equal(cache.size, 3);
  assert.equal(await cache.getOrLoad('a', 60_000, async () => 'a again'), 'a again'); // 'a' was the oldest
  assert.equal(await cache.getOrLoad('d', 60_000, async () => 'not used'), 'd');
});

test('invalidateAround drops now and again when the response closes', async () => {
  const cache = new RatReadCache();
  const res = new EventEmitter();
  await cache.getOrLoad('chat:p:c1', 60_000, async () => 'before');
  invalidateAround(cache, res, ['chat:']);
  await cache.getOrLoad('chat:p:c1', 60_000, async () => 'read while the write ran');
  res.emit('close');
  assert.equal(await cache.getOrLoad('chat:p:c1', 60_000, async () => 'after'), 'after');
});

test('/trim and /undo drop the cached status, so the next read sees the write', async (t) => {
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '0';
  t.after(() => {
    if (saved === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = saved;
  });
  let statusReads = 0;
  const fake = {
    runRatCorePython: async (script: string | { route: string }) => {
      if (typeof script !== 'string' && script.route === 'status.get_rat_core_status') statusReads += 1;
      return { ok: true, data: { ok: true, available: true, runtimes: [], route: null, saved: 0, applied: false } };
    },
    runRatCorePythonStream: async () => ({ ok: true, data: { ok: true } }),
  } as unknown as ReturnType<typeof createRatCoreExecutors>;
  const app = express();
  app.use(express.json());
  registerRatCoreRoutes(app, null, fake);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  await fetch(`${base}/api/rat-core/status?project=p&chatId=c1`);
  await fetch(`${base}/api/rat-core/status?project=p&chatId=c1`);
  assert.equal(statusReads, 1);
  await (await post('/api/rat-core/trim', { project: 'p', chatId: 'c1' })).json();
  await fetch(`${base}/api/rat-core/status?project=p&chatId=c1`);
  assert.equal(statusReads, 2);
  await (await post('/api/rat-core/undo', { patch: 'diff --git a/x b/x\n', apply: true, project: 'p' })).json();
  await fetch(`${base}/api/rat-core/status?project=p&chatId=c1`);
  assert.equal(statusReads, 3);
  assert.equal(getRatReadCache(fake).size, 1);
});

test('a background /tree run calls onExit once when it ends, however it ends', async () => {
  const { createTreeRunnerManager } = await import('./treeRunnerManager.ts');
  const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
  child.stdin = { write: () => true, end: () => undefined };
  const manager = createTreeRunnerManager({ spawn: () => child as never, kill: () => undefined });
  let ended = 0;
  manager.startResume('t1', { pyBin: 'python3', script: '', stdinPayload: {}, onExit: () => (ended += 1) });
  assert.equal(ended, 0);
  child.emit('exit', 0, null);
  child.emit('close', 0, null);
  assert.equal(ended, 1);
});
