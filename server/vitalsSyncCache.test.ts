import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreRoutes } from './ratCoreBridge.ts';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';

// The usage Sync button emptied the whole read cache, before and after: the next line, board and chat were all read
// cold although a sync changes only the saved quotas. It drops the vitals and the status (whose route reads the
// quotas), once, when it is done.

test('a usage sync drops the vitals and status reads, and keeps the line cached', async (t) => {
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '0';
  t.after(() => {
    if (saved === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = saved;
  });
  const reads = new Map<string, number>();
  const fake = {
    runRatCorePython: async (script: string | { route: string }) => {
      const route = typeof script === 'string' ? 'script' : script.route;
      reads.set(route, (reads.get(route) ?? 0) + 1);
      return { ok: true, data: { ok: true, available: true, runtimes: [], route: null, usage: [], projects: [], synced: {} } };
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
  const readAll = async () => {
    await (await fetch(`${base}/api/rat/line?archived=1`)).json();
    await (await fetch(`${base}/api/rat/vitals`)).json();
    await (await fetch(`${base}/api/rat-core/status?project=p&chatId=c1`)).json();
  };
  await readAll();
  await readAll();
  const before = Object.fromEntries(reads);
  assert.equal(before['graph.get_rat_line'], 1);
  assert.equal(before['status.get_rat_vitals'], 1);

  const sync = await fetch(`${base}/api/rat/vitals/sync`, { method: 'POST' });
  assert.equal(sync.status, 200);
  await readAll();
  assert.equal(reads.get('status.post_rat_vitals_sync'), 1);
  assert.equal(reads.get('graph.get_rat_line'), 1, 'the line is still cached');
  assert.equal(reads.get('status.get_rat_vitals'), 2, 'vitals read again');
  assert.equal(reads.get('status.get_rat_core_status'), (before['status.get_rat_core_status'] ?? 0) + 1, 'status read again');
});
