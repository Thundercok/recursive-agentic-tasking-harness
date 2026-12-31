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

// Delete of a RAT chat on the Desk: the log goes to the trash by its own key, and Unbin by the Desk's key brings it back.
test(
  '/api/rat/archive/delete with binKey, then unbin by that key, puts the transcript back from the trash',
  { skip: (!venvPython(ROOT_DIR) && 'no .venv (run uv sync)') || (process.platform !== 'linux' && 'freedesktop trash') },
  async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-archive-unbin-'));
    const stateDir = path.join(tmp, 'rat_state');
    const log = path.join(stateDir, 'sessions', 'proj_1a2b3c4d', 'c-1a2b3c.jsonl');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, JSON.stringify({ prompt: 'Fix the flaky test' }) + '\n', 'utf8');

    const saved = {
      RAT_STATE_DIR: process.env.RAT_STATE_DIR,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    };
    process.env.RAT_STATE_DIR = stateDir;
    process.env.XDG_DATA_HOME = path.join(tmp, 'data');
    process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
    t.after(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const app = express();
    app.use(express.json());
    registerRatCoreDiagnosticsRoutes(
      app,
      createRatCoreExecutors({ bin: venvPython(ROOT_DIR)!, baseArgs: [], label: 'venv' }, true)
    );
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (route: string, body: unknown) =>
      fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const binKey = 'worknode:proj:c-1a2b3c';
    await post('/api/rat/archive/bin', { key: binKey });
    const del = await post('/api/rat/archive/delete', {
      key: 'rat_state:sessions/proj_1a2b3c4d/c-1a2b3c.jsonl',
      binKey,
      confirm: true,
    });
    const delJson = (await del.json()) as { ok: boolean; trashed: string };
    assert.equal(delJson.ok, true);
    assert.equal(fs.existsSync(log), false);
    assert.equal(fs.existsSync(delJson.trashed), true);

    const unbin = await post('/api/rat/archive/state', { key: binKey, action: 'unbin' });
    const unbinJson = (await unbin.json()) as { ok: boolean; transcript?: string; binnedIds: string[] };
    assert.equal(unbinJson.ok, true);
    assert.equal(unbinJson.transcript, 'restored');
    assert.deepEqual(unbinJson.binnedIds, []);
    assert.equal(fs.readFileSync(log, 'utf8').includes('Fix the flaky test'), true);
    assert.equal(fs.existsSync(delJson.trashed), false);
  }
);
