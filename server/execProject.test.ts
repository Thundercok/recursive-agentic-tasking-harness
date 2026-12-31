import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreExecutionRoutes } from './ratCoreExecutionRoutes.ts';
import { createRatCoreExecutors, venvPython } from './ratCoreExecutors.ts';
import { ROOT_DIR } from './env.ts';

// The Desk console's /status, /vitals, /efficiency and /history ran in the RAT checkout (cwd ROOT_DIR), so `rat status`
// headed its output "RAT · <checkout>". They run in the open chat's project; with none open, they say so.
const posix = process.platform !== 'win32';

async function serve(t: test.TestContext, runner: { bin: string; baseArgs: string[]; label: string }) {
  const app = express();
  app.use(express.json());
  registerRatCoreExecutionRoutes(app, runner, createRatCoreExecutors(runner, true));
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (body: unknown) => {
    const res = await fetch(`${base}/api/rat/exec`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
}

function projects(t: test.TestContext): { base: string; repo: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-exec-proj-'));
  const repo = path.join(base, 'repo0');
  fs.mkdirSync(repo);
  const saved = { p: process.env.RAT_PROJECTS_DIR, s: process.env.RAT_STATE_DIR };
  process.env.RAT_PROJECTS_DIR = base;
  process.env.RAT_STATE_DIR = path.join(base, '.state');
  t.after(() => {
    for (const [k, v] of [['RAT_PROJECTS_DIR', saved.p], ['RAT_STATE_DIR', saved.s]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { base, repo: fs.realpathSync(repo) };
}

test('/api/rat/exec runs the command in the open chat\'s project', { skip: !posix }, async (t) => {
  const { repo } = projects(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-exec-pwd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'fake-python');
  fs.writeFileSync(bin, '#!/bin/sh\npwd -P\n', { mode: 0o755 });
  const post = await serve(t, { bin, baseArgs: ['-m', 'rat'], label: 'fake' });
  for (const cmd of ['status', 'vitals', 'efficiency', 'history']) {
    const { body } = await post({ argv: [cmd], project: 'repo0' });
    assert.equal(body.envelope?.data?.stdout, repo, `${cmd}: ${JSON.stringify(body).slice(0, 300)}`);
  }
});

test('/api/rat/exec with no project open says so and runs nothing', { skip: !posix }, async (t) => {
  projects(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-exec-none-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, 'ran');
  const bin = path.join(dir, 'fake-python');
  fs.writeFileSync(bin, `#!/bin/sh\ntouch '${marker}'\npwd\n`, { mode: 0o755 });
  const post = await serve(t, { bin, baseArgs: ['-m', 'rat'], label: 'fake' });
  const none = await post({ argv: ['status'] });
  assert.equal(none.body.envelope?.ok, false, JSON.stringify(none.body).slice(0, 300));
  assert.match(none.body.envelope.data.error, /no project is open/i);
  const unknown = await post({ argv: ['status'], project: 'nope-not-here' });
  assert.equal(unknown.body.envelope?.ok, false);
  assert.match(unknown.body.envelope.data.error, /nope-not-here/);
  assert.equal(fs.existsSync(marker), false, 'the command ran');
});

test('`rat status` from the Desk names the project, not the RAT checkout', { skip: (!posix || !venvPython(ROOT_DIR)) && 'no .venv' }, async (t) => {
  const { repo } = projects(t);
  const post = await serve(t, { bin: venvPython(ROOT_DIR)!, baseArgs: ['-m', 'rat'], label: 'venv' });
  const { body } = await post({ argv: ['status'], project: 'repo0' });
  const out: string = body.envelope?.data?.stdout ?? '';
  const header = out.split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(header, /^RAT · /, out.slice(0, 300) || JSON.stringify(body).slice(0, 400));
  assert.ok(header.includes(path.basename(repo)), header);
  assert.ok(!header.includes(ROOT_DIR), header); // the checkout's path, not its bare name: a temp folder may contain "rat"
});
