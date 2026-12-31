import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreExecutionRoutes } from './ratCoreExecutionRoutes.ts';
import { createRatCoreExecutors } from './ratCoreExecutors.ts';

const posix = process.platform !== 'win32';

async function serveWith(t: test.TestContext, script: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-exec-err-'));
  const bin = path.join(dir, 'fake-python');
  fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  // The console runs rat in the open chat's project: the test's folder stands in for it.
  process.env.RAT_PROJECTS_DIR = os.tmpdir();
  const runner = { bin, baseArgs: ['-m', 'rat'], label: 'fake' };
  const app = express();
  app.use(express.json());
  registerRatCoreExecutionRoutes(app, runner, createRatCoreExecutors(runner, true));
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/exec`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ argv: ['status'], project: path.basename(dir) }),
  });
  return (await res.json()) as Record<string, any>;
}

// `rat status` with no agent CLI installed dies with a traceback; the whole 20-line traceback
// became the error text and the summary card, burying the one line that says what is wrong.
test('/api/rat/exec: a Python traceback is reported by its last line, with the full text kept apart', { skip: !posix }, async (t) => {
  const body = await serveWith(
    t,
    [
      `echo 'Traceback (most recent call last):' >&2`,
      `echo '  File "rat/cli.py", line 38, in cmd_status' >&2`,
      `echo '    dec = engine.choose_agent(runtimes=runtimes)' >&2`,
      `echo 'RuntimeError: No supported agent CLI found on PATH.' >&2`,
      'exit 1',
    ].join('\n')
  );
  const env = body.envelope;
  assert.equal(env.ok, false);
  assert.equal(env.data.error, 'RuntimeError: No supported agent CLI found on PATH.');
  assert.match(env.data.stderr, /Traceback/);
  const summary = env.view.blocks.find((b: { type: string }) => b.type === 'summary');
  assert.equal(summary.data.text, 'RuntimeError: No supported agent CLI found on PATH.');
});

test('/api/rat/exec: a missing Python module names the module and the command that installs it', { skip: !posix }, async (t) => {
  const body = await serveWith(
    t,
    [
      `echo 'Traceback (most recent call last):' >&2`,
      `echo "ModuleNotFoundError: No module named 'yaml'" >&2`,
      'exit 1',
    ].join('\n')
  );
  assert.equal(body.bridgeAvailable, false);
  assert.match(body.reason, /yaml/);
  assert.match(body.reason, /uv sync/);
});
