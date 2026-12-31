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
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('/api/rat/exec: a command that hangs says it timed out and leaves no process behind', { skip: !posix, timeout: 30_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-exec-'));
  const pidFile = path.join(dir, 'child.pid');
  const slow = path.join(dir, 'slow-python');
  // stands in for `python -m rat status` whose probe of an agent CLI hangs
  fs.writeFileSync(slow, `#!/bin/sh\nsleep 300 &\necho $! > "${pidFile}"\nwait\n`, { mode: 0o755 });
  let kid = 0;
  t.after(() => {
    if (kid && alive(kid)) process.kill(kid, 'SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // The console runs rat in the open chat's project: the test's folder stands in for it.
  process.env.RAT_PROJECTS_DIR = os.tmpdir();
  const runner = { bin: slow, baseArgs: ['-m', 'rat'], label: 'slow' };
  const app = express();
  app.use(express.json());
  // 3 s, not less: under a parallel `npm test` the shell can take most of a second to start, and a timeout that
  // kills it before it writes child.pid fails the test for the wrong reason (ENOENT on the pid file).
  registerRatCoreExecutionRoutes(app, runner, createRatCoreExecutors(runner, true), { execTimeoutMs: 3000 });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;

  const res = await fetch(`http://127.0.0.1:${port}/api/rat/exec`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ argv: ['status'], project: path.basename(dir) }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json();
  assert.equal(body.envelope.ok, false);
  assert.match(body.envelope.data.error, /timed out after/i);
  assert.match(body.envelope.view.title, /timed out/i);

  kid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  const until = Date.now() + 5000;
  while (alive(kid) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(kid), false, 'the command\'s child process is still running');
});
