import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalPythonAiHelpers } from './localPythonAi.ts';

const posix = process.platform !== 'win32';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('a local Q&A timeout ends the helper processes the model started', { skip: !posix, timeout: 40000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-localai-'));
  const pidFile = path.join(dir, 'helper.pid');
  const fakePy = path.join(dir, 'fake-python');
  // stands in for a Python run that starts a helper and then hangs; both ignore SIGTERM
  fs.writeFileSync(fakePy, `#!/bin/sh\ntrap '' TERM\nsleep 60 &\necho $! > "${pidFile}"\nwait\n`, { mode: 0o755 });
  let helper = 0;
  try {
    const prev = process.env.RAT_AGENTP_PYTHON_BIN;
    delete process.env.RAT_AGENTP_PYTHON_BIN;
    const { tryLocalPythonAsk } = createLocalPythonAiHelpers(fakePy, { askTimeoutMs: 500 });
    const res = await tryLocalPythonAsk('q', []);
    if (prev !== undefined) process.env.RAT_AGENTP_PYTHON_BIN = prev;
    assert.equal(res.ok, false);
    helper = Number(fs.readFileSync(pidFile, 'utf8').trim());
    assert.ok(helper > 0);
    const until = Date.now() + 5000;
    while (alive(helper) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    assert.equal(alive(helper), false, 'helper process still running after the timeout');
  } finally {
    if (helper && alive(helper)) process.kill(helper, 'SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
