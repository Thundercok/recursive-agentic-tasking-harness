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

// The web app is a viewer of one ordered event log per /tree: the list, then one tree and its events after a seq.
test('/api/rat-core/trees lists trees and serves one tree with its events after a seq', { skip: !venvPython(ROOT_DIR) && 'no .venv (run uv sync)' }, async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-trees-'));
  const dir = path.join(state, 'trees');
  fs.mkdirSync(dir);
  const tree = {
    id: 'abc123def0', goal: 'fix the trim bug\nmore', workdir: state, status: 'running', phase: 'leaves', seq: 3,
    root: { id: 'root', goal: 'fix the trim bug', status: 'failed' },
    nodes: [{ id: 'a', goal: 'do a', status: 'done' }, { id: 'b', goal: 'do b', status: 'running' }],
    budget: { max_usd: 2, max_tokens: 4000000, spent_usd: 0.25, spent_tokens: 1200, calls: 3 },
  };
  fs.writeFileSync(path.join(dir, `${tree.id}.json`), JSON.stringify(tree));
  fs.writeFileSync(path.join(dir, `${tree.id}.events.jsonl`),
    [1, 2, 3].map((seq) => JSON.stringify({ seq, kind: seq === 1 ? 'tree_start' : 'node_start', node: seq === 1 ? '' : 'a' })).join('\n') + '\n');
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
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat-core/trees`;

  const list = (await (await fetch(base)).json()) as { trees: Array<Record<string, unknown>> };
  assert.equal(list.trees.length, 1);
  assert.deepEqual(
    { id: list.trees[0].id, goal: list.trees[0].goal, leaves: list.trees[0].leaves, done: list.trees[0].done },
    { id: tree.id, goal: 'fix the trim bug', leaves: 2, done: 1 });

  const one = (await (await fetch(`${base}/${tree.id}?after=1`)).json()) as { ok: boolean; tree: { nodes: unknown[] }; events: Array<{ seq: number }> };
  assert.equal(one.ok, true);
  assert.equal(one.tree.nodes.length, 2);
  assert.deepEqual(one.events.map((e) => e.seq), [2, 3]);

  assert.equal((await fetch(`${base}/ffff0000`)).status, 404);
  assert.equal((await fetch(`${base}/..%2Fsecrets`)).status, 400);
});
