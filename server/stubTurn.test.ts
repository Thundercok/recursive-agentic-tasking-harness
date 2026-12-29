import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { readRepoTurn } from '../src/engine/repoTurn.ts';
import { registerRatCoreDiagnosticsRoutes } from './ratCoreDiagnosticsRoutes.ts';

// The switch says "local placeholder replies instead of calling live models", but a chat turn ran the real agent.
test('/api/rat/turn starts no agent while stubs are on', async (t) => {
  const before = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '1';
  t.after(() => {
    if (before === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = before;
  });
  let started = 0;
  const app = express();
  app.use(express.json());
  registerRatCoreDiagnosticsRoutes(app, {
    runRatCorePython: (async () => ({ ok: true, data: {} })) as never,
    runRatCorePythonStream: (async () => {
      started += 1;
      return { ok: true, data: {} };
    }) as never,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'demo', chatId: 'c-000001', prompt: 'Fix it' }),
  });
  const done = await readRepoTurn(res.body!, () => {});
  assert.equal(started, 0);
  assert.deepEqual([done.ok, done.stub, done.saved, done.agent], [true, true, false, 'stub']);
  assert.match(done.text, /Stubs/);
});
