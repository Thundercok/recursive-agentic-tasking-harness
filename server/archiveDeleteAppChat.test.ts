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

// Delete of a Claude Code chat on the Desk: its transcript, and the one it left in another folder, go to the trash;
// Unbin by the Desk's key brings both back.
test(
  '/api/rat/archive/delete of a claude: key with alsoKeys moves every transcript of the chat, and unbin brings them back',
  { skip: (!venvPython(ROOT_DIR) && 'no .venv (run uv sync)') || (process.platform !== 'linux' && 'freedesktop trash') },
  async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-archive-app-'));
    const projects = path.join(tmp, 'claude', 'projects');
    const a = path.join(projects, '-home-u-app', 's1.jsonl');
    const b = path.join(projects, '-home-u-app--claude-worktrees-x', 's1.jsonl');
    for (const f of [a, b]) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Fix it' } }) + '\n', 'utf8');
    }
    const saved = {
      RAT_STATE_DIR: process.env.RAT_STATE_DIR,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    };
    process.env.RAT_STATE_DIR = path.join(tmp, 'rat_state');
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

    const binKey = 'worknode:app:claude:s1';
    await post('/api/rat/archive/bin', { key: binKey });
    const del = await post('/api/rat/archive/delete', {
      key: 'claude:-home-u-app--claude-worktrees-x/s1.jsonl',
      alsoKeys: ['claude:-home-u-app/s1.jsonl', 'rat_state:sessions/x_1/y.jsonl'],
      binKey,
      confirm: true,
    });
    const delJson = (await del.json()) as { ok: boolean; alsoTrashed?: number };
    assert.equal(delJson.ok, true);
    assert.equal(delJson.alsoTrashed, 1); // the key of another source is not taken
    assert.equal(fs.existsSync(a) || fs.existsSync(b), false);

    const unbin = await post('/api/rat/archive/state', { key: binKey, action: 'unbin' });
    const unbinJson = (await unbin.json()) as { ok: boolean; transcript?: string; binnedIds: string[] };
    assert.equal(unbinJson.transcript, 'restored');
    assert.deepEqual(unbinJson.binnedIds, []);
    assert.equal(fs.existsSync(a) && fs.existsSync(b), true);
  }
);
