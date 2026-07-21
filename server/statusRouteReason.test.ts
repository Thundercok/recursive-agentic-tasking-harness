import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreDiagnosticsRoutes } from './ratCoreDiagnosticsRoutes.ts';
import { ROOT_DIR } from './env.ts';
import { createRatCoreExecutors, venvPython } from './ratCoreExecutors.ts';

// With no agent CLI on PATH, /api/rat-core/status answered route: null and nothing else: rat's own
// reason ("No agent CLI found on PATH. Install one of ...") was swallowed.
test('/api/rat-core/status says why there is no route', { skip: !venvPython(ROOT_DIR) && 'no .venv (run uv sync)' }, async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-status-'));
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-nobin-'));
  const saved = { path: process.env.PATH, state: process.env.RAT_STATE_DIR, stub: process.env.RAT_STUB_MODE, key: process.env.GEMINI_API_KEY, api: process.env.API_KEY };
  process.env.PATH = emptyBin; // no agent CLI at all
  process.env.RAT_STATE_DIR = state;
  process.env.RAT_STUB_MODE = '0';
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  t.after(() => {
    for (const [k, v] of Object.entries({ PATH: saved.path, RAT_STATE_DIR: saved.state, RAT_STUB_MODE: saved.stub, GEMINI_API_KEY: saved.key, API_KEY: saved.api })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(state, { recursive: true, force: true });
  });
  const ex = createRatCoreExecutors({ bin: venvPython(ROOT_DIR)!, baseArgs: ['-m', 'rat'], label: 'venv' }, true);
  const app = express();
  registerRatCoreDiagnosticsRoutes(app, ex);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const body = (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat-core/status`)).json()) as {
    available: boolean;
    route: unknown;
    route_error?: string;
  };
  assert.equal(body.available, true, JSON.stringify(body).slice(0, 300));
  assert.equal(body.route, null);
  assert.match(body.route_error ?? '', /agent CLI/i);
});
