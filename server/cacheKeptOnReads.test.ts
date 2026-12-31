import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreRoutes } from './ratCoreBridge.ts';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';

// /api/rat/exec runs only read-only rat commands (status, vitals, efficiency, history), and an upload writes a file
// no cached read lists (state/images, state/attachments); both dropped the whole read cache, so the next canvas
// reads all went back to Python.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('a read-only /api/rat/exec and an upload keep the cached reads', async (t) => {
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
      return { ok: true, data: { ok: true, available: true, runtimes: [], route: null, path: '/x.png', name: 'x.png' } };
    },
    runRatCorePythonStream: async () => ({ ok: true, data: { ok: true } }),
  } as unknown as ReturnType<typeof createRatCoreExecutors>;
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  registerRatCoreRoutes(app, { bin: process.execPath, baseArgs: ['-e', 'process.exit(0)', '--'], label: 'fake' }, fake);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const status = () => fetch(`${base}/api/rat-core/status?project=p&chatId=c1`).then((r) => r.json());

  await status();
  await status();
  assert.equal(statusReads, 1);
  for (const cmd of ['status', 'vitals', 'efficiency', 'history']) {
    const r = await post('/api/rat/exec', { argv: [cmd] });
    await r.text();
  }
  await status();
  assert.equal(statusReads, 1, 'a read-only rat command dropped the cache');
  const img = await post('/api/rat/images', { dataUrl: `data:image/png;base64,${PNG}` });
  assert.equal(img.status, 200);
  await img.text();
  const file = await post('/api/rat/files', { dataUrl: 'data:text/plain;base64,aGk=', filename: 'a.txt' });
  assert.equal(file.status, 200);
  await file.text();
  await status();
  assert.equal(statusReads, 1, 'an upload dropped the cache');
});
