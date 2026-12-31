import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { ROOT_DIR } from './env.ts';
import { detectPythonRunner, venvPython } from './ratCoreExecutors.ts';

function fakeCheckout(withVenv: boolean): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-runner-'));
  fs.mkdirSync(path.join(root, 'rat'));
  fs.writeFileSync(path.join(root, 'rat', '__main__.py'), '');
  if (withVenv) {
    const bin = process.platform === 'win32' ? path.join(root, '.venv', 'Scripts') : path.join(root, '.venv', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'python.exe' : 'python'), '');
  }
  return root;
}

test('runner uses `-m rat` (the real entry point) and prefers the checkout venv', () => {
  const plain = fakeCheckout(false);
  assert.deepEqual(detectPythonRunner({}, plain)?.baseArgs, ['-m', 'rat']);
  assert.equal(detectPythonRunner({}, plain)?.bin, 'python3');

  const withVenv = fakeCheckout(true);
  const r = detectPythonRunner({}, withVenv);
  assert.equal(r?.bin, venvPython(withVenv));
  assert.deepEqual(r?.baseArgs, ['-m', 'rat']);

  assert.deepEqual(detectPythonRunner({ RAT_PYTHON_BIN: '/usr/bin/python3' }, plain)?.baseArgs, ['-m', 'rat']);
  assert.equal(detectPythonRunner({}, fs.mkdtempSync(path.join(os.tmpdir(), 'rat-empty-'))), null);
});

test('/api/rat/exec runs `rat status` through the bridge', { skip: !venvPython(ROOT_DIR) && 'no .venv (run uv sync)' }, async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-state-'));
  process.env.RAT_STATE_DIR = state;
  process.env.RAT_PROJECTS_DIR = os.tmpdir(); // the console runs rat in the open chat's project: here the state folder
  const { app } = await createApp({ apiOnly: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;

  const health = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { hasPythonBridge: boolean };
  assert.equal(health.hasPythonBridge, true);

  const res = await fetch(`http://127.0.0.1:${port}/api/rat/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ argv: ['status'], project: path.basename(state) }),
  });
  const body = (await res.json()) as { bridgeAvailable: boolean; envelope?: unknown; reason?: string };
  assert.equal(body.bridgeAvailable, true, JSON.stringify(body).slice(0, 400));
  assert.equal((body.envelope as { ok?: boolean } | undefined)?.ok, true, JSON.stringify(body).slice(0, 400));
});
