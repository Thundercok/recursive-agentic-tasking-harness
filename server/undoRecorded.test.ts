import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreExecutionRoutes } from './ratCoreExecutionRoutes.ts';
import { createRatCoreExecutors, detectPythonRunner } from './ratCoreExecutors.ts';
import { ROOT_DIR } from './env.ts';

// Only dry runs here: the route works on this checkout.
test('undo refuses a patch that no recorded run produced', async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'ratundo-'));
  const prevState = process.env.RAT_STATE_DIR;
  process.env.RAT_STATE_DIR = state;
  t.after(() => {
    if (prevState === undefined) delete process.env.RAT_STATE_DIR;
    else process.env.RAT_STATE_DIR = prevState;
  });
  const recorded =
    'diff --git a/zz_probe.txt b/zz_probe.txt\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/zz_probe.txt\n@@ -0,0 +1 @@\n+x\n';
  fs.mkdirSync(path.join(state, 'raw'));
  fs.writeFileSync(path.join(state, 'raw', 'rat-x-1.json'), JSON.stringify({ diff: recorded }));

  const runner = detectPythonRunner(process.env, ROOT_DIR);
  const app = express();
  app.use(express.json());
  registerRatCoreExecutionRoutes(app, runner, createRatCoreExecutors(runner, true));
  const server = await new Promise<ReturnType<typeof app.listen>>((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const { port } = server.address() as AddressInfo;
  const post = async (patch: string) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/rat-core/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch, apply: false, project: 'some-project' }),
      signal: AbortSignal.timeout(20_000),
    });
    return (await r.json()) as { ok: boolean; message: string };
  };

  const evil = recorded.replaceAll('zz_probe', 'zz_other');
  const bad = await post(evil);
  assert.equal(bad.ok, false);
  assert.match(bad.message, /does not match any recorded RAT run/);
  const good = await post(recorded);
  assert.doesNotMatch(good.message, /does not match any recorded RAT run/);
});
