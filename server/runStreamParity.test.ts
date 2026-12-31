import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreExecutionRoutes } from './ratCoreExecutionRoutes.ts';

// rat ran and reported a failure (no agent CLI, a quota stop): /api/rat-core/run says available: true,
// the live stream said available: false, as if rat itself could not be started.
test('the run stream reports a failure rat reported the same way /api/rat-core/run does', async (t) => {
  const saved = { stub: process.env.RAT_STUB_MODE, key: process.env.GEMINI_API_KEY, api: process.env.API_KEY };
  process.env.RAT_STUB_MODE = '0';
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  const failed = { ok: true, data: { schema: 'rat.execution/1', ok: false, operation: 'single', payload: {}, error: 'No agent CLI found on PATH.' } };
  const app = express();
  app.use(express.json());
  registerRatCoreExecutionRoutes(app, null, {
    runRatCorePython: (async () => failed) as never,
    runRatCorePythonStream: (async () => failed) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [k, v] of [['RAT_STUB_MODE', saved.stub], ['GEMINI_API_KEY', saved.key], ['API_KEY', saved.api]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat-core`;
  const post = (p: string) =>
    fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'x', mode: 'ask', project: 'p' }) });
  const json = (await (await post('/run')).json()) as { available: boolean; reason: string };
  const text = await (await post('/run/stream')).text();
  const streamed = JSON.parse(/event: result\ndata: (.*)/.exec(text)?.[1] ?? '{}') as { available: boolean; reason: string };
  assert.equal(json.available, true);
  assert.equal(streamed.available, json.available);
  assert.equal(streamed.reason, json.reason);
});
