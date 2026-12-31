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

type Board = { available: boolean; reason?: string; project: string; sessions: Array<Record<string, unknown>>; couplings: unknown[] };

async function get(t: { after: (fn: () => unknown) => void }, hasRat: boolean, query = ''): Promise<Board> {
  const app = express();
  registerRatCoreDiagnosticsRoutes(app, createRatCoreExecutors({ bin: venvPython(ROOT_DIR) ?? 'python3', baseArgs: [], label: 'test' }, hasRat));
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/board${query}`);
  assert.equal(res.status, 200);
  return (await res.json()) as Board;
}

test('/api/rat/board serves a project\'s chats as BoardSession and SessionCoupling', { skip: !venvPython(ROOT_DIR) && 'no .venv (run uv sync)' }, async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-board-'));
  const prev = process.env.RAT_STATE_DIR;
  process.env.RAT_STATE_DIR = state;
  t.after(() => {
    if (prev === undefined) delete process.env.RAT_STATE_DIR;
    else process.env.RAT_STATE_DIR = prev;
    fs.rmSync(state, { recursive: true, force: true });
  });
  const seed = createRatCoreExecutors({ bin: venvPython(ROOT_DIR)!, baseArgs: [], label: 'venv' }, true);
  const seeded = await seed.runRatCorePython([
    'from pathlib import Path',
    'from rat.config import load_config',
    'from rat.store import SessionTurn, WorkspaceStore',
    's = WorkspaceStore(load_config())',
    's.record_project_visit(Path(".").resolve(), s.load_state())',  // as a real turn does: a worktree is found by it
    'd = "diff --git a/README.md b/README.md\\n--- a/README.md\\n+++ b/README.md\\n@@ -1 +1 @@\\n+x\\n"',
    'for c in ("c-one", "c-two"):',
    '    s.append_turn(Path(".").resolve(), SessionTurn.make("claude", "xin chào", "xong", "verified", diff=d), chat_id=c)',
    'print("{}")',
  ].join('\n'), {}, 15000);
  assert.equal(seeded.ok, true);

  // No project named: a clear "no project" answer, never the last project used.
  const none = await get(t, true);
  assert.equal(none.available, false);
  assert.match(none.reason ?? '', /No project given/);
  assert.deepEqual(none.sessions, []);

  const data = await get(t, true, `?project=${encodeURIComponent(path.basename(ROOT_DIR))}`);
  assert.equal(data.available, true);
  assert.deepEqual(data.sessions.map((s) => s.id).sort(), ['c-one', 'c-two']);
  assert.equal(data.sessions[0].title, 'xin chào');
  assert.deepEqual(data.sessions[0].touchedFiles, ['README.md']);
  assert.equal(data.couplings.length, 1);
  assert.deepEqual({ ...(data.couplings[0] as object), fromId: '', toId: '' },
    { fromId: '', toId: '', kind: 'same_file', sharedFiles: ['README.md'] });

  const named = await get(t, true, `?project=${encodeURIComponent(path.basename(ROOT_DIR))}`);
  assert.equal(named.sessions.length, 2);
  const unknown = await get(t, true, '?project=no-such-project');
  assert.equal(unknown.available, false);
  assert.match(unknown.reason ?? '', /no-such-project/);
  assert.deepEqual(unknown.sessions, []);
});

test('/api/rat/board says why there is no data instead of failing', async (t) => {
  const data = await get(t, false);
  assert.equal(data.available, false);
  assert.ok(data.reason);
  assert.deepEqual([data.sessions, data.couplings], [[], []]);
});
