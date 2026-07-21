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

// A raw log cut short (disk full, killed mid-write) came back as 200 with the error
// "json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)".
test('/api/rat-core/raw names a raw log it cannot read', { skip: !venvPython(ROOT_DIR) && 'no .venv (run uv sync)' }, async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-raw-'));
  fs.mkdirSync(path.join(state, 'raw'));
  fs.writeFileSync(path.join(state, 'raw', 'rat-claude-111.json'), '{"task_id": "rat-claude-111", "stdout": "cut');
  fs.writeFileSync(path.join(state, 'raw', 'rat-claude-222.json'), '["not", "an", "object"]');
  const prev = process.env.RAT_STATE_DIR;
  process.env.RAT_STATE_DIR = state;
  t.after(() => {
    if (prev === undefined) delete process.env.RAT_STATE_DIR;
    else process.env.RAT_STATE_DIR = prev;
    fs.rmSync(state, { recursive: true, force: true });
  });
  const app = express();
  registerRatCoreDiagnosticsRoutes(app, createRatCoreExecutors({ bin: venvPython(ROOT_DIR)!, baseArgs: [], label: 'venv' }, true));
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  for (const id of ['rat-claude-111', 'rat-claude-222']) {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat-core/raw?taskId=${id}`);
    const body = (await res.json()) as { ok: boolean; error: string };
    assert.equal(res.status, 500, id);
    assert.equal(body.ok, false);
    assert.match(body.error, new RegExp(`${id}.*cannot be read`), body.error);
  }
});
