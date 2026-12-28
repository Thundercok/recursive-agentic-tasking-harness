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

test(
  '/api/rat/archive* persists shelved/done/binned state and ranks context-relevant entries first',
  { skip: !venvPython(ROOT_DIR) && 'no .venv (run uv sync)' },
  async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-archive-routes-'));
    const claudeHome = path.join(tmp, 'claude_cfg');
    const stateDir = path.join(tmp, 'rat_state');
    fs.mkdirSync(path.join(claudeHome, 'projects', 'rat'), { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });

    fs.writeFileSync(
      path.join(claudeHome, 'projects', 'rat', 's_rel.jsonl'),
      JSON.stringify({ prompt: 'Ghost badge workGraph layout', text: 'archive_rank_probe' }) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(claudeHome, 'projects', 'rat', 's_done.jsonl'),
      JSON.stringify({ prompt: 'Finished cleanup', text: 'archive_rank_probe' }) + '\n',
      'utf8'
    );

    const prevState = process.env.RAT_STATE_DIR;
    const prevClaude = process.env.CLAUDE_CONFIG_DIR;
    process.env.RAT_STATE_DIR = stateDir;
    process.env.CLAUDE_CONFIG_DIR = claudeHome;
    t.after(() => {
      if (prevState === undefined) delete process.env.RAT_STATE_DIR;
      else process.env.RAT_STATE_DIR = prevState;
      if (prevClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = prevClaude;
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

    // 1. Update orthogonal visibility + workStatus
    const kRel = 'claude:rat/s_rel.jsonl';
    const kDone = 'claude:rat/s_done.jsonl';
    const up1 = await fetch(`${base}/api/rat/archive/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: kRel,
        visibility: 'shelved',
        workStatus: 'open',
        relatedNodeId: 'node-1',
        repo: 'rat',
      }),
    });
    assert.equal(up1.status, 200);
    const up1Json = (await up1.json()) as { ok: boolean; visibility: string; work_status: string };
    assert.equal(up1Json.ok, true);
    assert.equal(up1Json.visibility, 'shelved');
    assert.equal(up1Json.work_status, 'open');

    const up2 = await fetch(`${base}/api/rat/archive/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: kDone, visibility: 'shelved', workStatus: 'done', repo: 'rat' }),
    });
    assert.equal(up2.status, 200);

    // 2. Context-aware entries endpoint ranks open+relevant ghost entry first and filters deep_background when requested
    const entriesRes = await fetch(
      `${base}/api/rat/archive/entries?source=claude&context=${encodeURIComponent('workGraph ghost badge')}&repo=rat&nodeId=node-1&includeDeep=0`
    );
    assert.equal(entriesRes.status, 200);
    const entriesJson = (await entriesRes.json()) as {
      available: boolean;
      entries: Array<{ key: string; tier: string }>;
    };
    assert.equal(entriesJson.available, true);
    assert.deepEqual(
      entriesJson.entries.map((e) => e.key),
      [kRel]
    );
    assert.equal(entriesJson.entries[0].tier, 'ghost');

    // 3. Bin hides entry completely from search & entries without deleting file; unbin restores it
    const binRes = await fetch(`${base}/api/rat/archive/bin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: kDone }),
    });
    assert.equal(binRes.status, 200);
    assert.equal(fs.existsSync(path.join(claudeHome, 'projects', 'rat', 's_done.jsonl')), true);

    const searchRes = await fetch(
      `${base}/api/rat/archive/search?q=archive_rank_probe&source=claude&context=workGraph&repo=rat`
    );
    const searchJson = (await searchRes.json()) as {
      available: boolean;
      hits: Array<{ key: string }>;
    };
    assert.equal(searchJson.available, true);
    assert.deepEqual(
      searchJson.hits.map((h) => h.key),
      [kRel]
    );

    const unbinRes = await fetch(`${base}/api/rat/archive/unbin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: kDone }),
    });
    assert.equal(unbinRes.status, 200);
    const stateRes = await fetch(`${base}/api/rat/archive/state`);
    const stateJson = (await stateRes.json()) as { binnedIds: string[] };
    assert.deepEqual(stateJson.binnedIds, []);
  }
);
