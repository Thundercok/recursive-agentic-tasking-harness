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

type Page = { available: boolean; entries: { key: string }[]; total?: number; nextOffset?: number | null; asOf?: number };

test(
  '/api/rat/archive/entries pages through every chat in the archive order (100 a page, at most 500)',
  { skip: !venvPython(ROOT_DIR) && 'no .venv (run uv sync)' },
  async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-archive-paging-'));
    const claudeHome = path.join(tmp, 'claude_cfg');
    const stateDir = path.join(tmp, 'rat_state');
    fs.mkdirSync(stateDir, { recursive: true });
    for (let i = 0; i < 130; i++) {
      const dir = path.join(claudeHome, 'projects', `-Users-me-Github-repo${i % 5}`);
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, `s${String(i).padStart(3, '0')}.jsonl`);
      fs.writeFileSync(f, JSON.stringify({ prompt: `chat ${i}` }) + '\n', 'utf8');
      const when = new Date(Date.UTC(2026, 11, 1) + i * 60_000);
      fs.utimesSync(f, when, when);
    }
    const saved = { RAT_STATE_DIR: process.env.RAT_STATE_DIR, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
    process.env.RAT_STATE_DIR = stateDir;
    process.env.CLAUDE_CONFIG_DIR = claudeHome;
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
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/archive/entries?includeDeep=1&source=claude`;
    const get = async (q: string) => (await (await fetch(`${base}${q}`)).json()) as Page;

    const first = await get('');
    assert.equal(first.available, true);
    assert.equal(first.entries.length, 100, 'a page is 100 unless asked');
    assert.equal(first.total, 130, 'and says how many there are');
    assert.equal(first.nextOffset, 100);
    assert.equal(typeof first.asOf, 'number');

    const second = await get(`&offset=${first.nextOffset}&asOf=${first.asOf}`);
    assert.equal(second.entries.length, 30);
    assert.equal(second.nextOffset, null, 'the last page says so');

    const all = await get('&limit=5000');
    assert.equal(all.entries.length, 130, 'up to 500 in one page');
    assert.deepEqual(
      [...first.entries, ...second.entries].map((e) => e.key),
      all.entries.map((e) => e.key),
      'the pages keep the order of the whole list'
    );
    assert.equal(new Set(all.entries.map((e) => e.key)).size, 130);
  }
);
