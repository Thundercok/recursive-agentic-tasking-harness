import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreExecutionRoutes } from './ratCoreExecutionRoutes.ts';

// The run stream sent nothing between rat's progress events, so a quiet agent turn (a minute of
// thinking) let nginx and similar proxies close it, and without X-Accel-Buffering: no they held every
// event back until the end. The chat stream already sends that header.
test('/api/rat-core/run/stream keeps a quiet run alive and asks proxies not to buffer it', async (t) => {
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '0';
  const app = express();
  app.use(express.json());
  registerRatCoreExecutionRoutes(
    app,
    null,
    {
      runRatCorePython: (async () => ({ ok: false, reason: 'unused' })) as never,
      runRatCorePythonStream: (async () => {
        await new Promise((r) => setTimeout(r, 700));
        return { ok: true, data: { ok: true, mode: 'single', winner: { response: 'done' } } };
      }) as never,
    },
    { heartbeatMs: 100 }
  );
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (saved === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = saved;
  });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat-core/run/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'think for a while', agent: 'claude', project: 'p' }),
  });
  assert.equal(res.headers.get('x-accel-buffering'), 'no');
  const text = await res.text();
  assert.ok((text.match(/^: ping$/gm) || []).length >= 3, text);
  assert.match(text, /event: result/);
});
