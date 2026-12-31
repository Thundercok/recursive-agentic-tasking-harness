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

const python = venvPython(ROOT_DIR);

test(
  'a long chat: the Desk gets its last 40 turns, the whole chat\'s count and tokens, and older pages on request',
  { skip: !python && 'no .venv (run uv sync)' },
  async (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rat-chat-pages-')));
    const prev = process.env.RAT_STATE_DIR;
    process.env.RAT_STATE_DIR = path.join(dir, 'state');
    t.after(() => {
      if (prev === undefined) delete process.env.RAT_STATE_DIR;
      else process.env.RAT_STATE_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const executors = createRatCoreExecutors({ bin: python!, baseArgs: [], label: 'test' }, true);
    const seeded = await executors.runRatCorePython(
      [
        'import json, sys',
        'from pathlib import Path',
        'from rat.config import load_config',
        'from rat.store import SessionTurn, WorkspaceStore',
        'proj = Path(json.loads(sys.stdin.read())["dir"]) / "app"',
        'proj.mkdir()',
        's = WorkspaceStore(load_config())',
        'state = s.load_state()',
        'state.recent_projects = [str(proj)]',
        's.save_state(state)',
        'for i in range(45):',
        '    s.append_turn(proj, SessionTurn(timestamp="2026-12-30T10:00:00+00:00", agent="claude", prompt=f"step {i}", response=f"answer {i}", verdict="verified", tokens=10), chat_id="c-long")',
        'print("{}")',
      ].join('\n'),
      { dir },
      15000
    );
    assert.equal(seeded.ok, true, seeded.ok ? '' : seeded.reason);

    const app = express();
    registerRatCoreDiagnosticsRoutes(app, executors);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/chat?project=app&chatId=c-long`;
    const last = await (await fetch(base)).json();
    assert.equal(last.turnCount, 45);
    assert.equal(last.firstTurn, 5);
    assert.equal(last.tokens, 450);
    assert.equal(last.messages[0].id, 'c-long-u-5');
    const older = await (await fetch(`${base}&before=${last.firstTurn}`)).json();
    assert.equal(older.firstTurn, 0);
    assert.deepEqual(
      older.messages.map((m: { content: string }) => m.content),
      ['step 0', 'answer 0', 'step 1', 'answer 1', 'step 2', 'answer 2', 'step 3', 'answer 3', 'step 4', 'answer 4']
    );
    // A bad page is the last page, not an error.
    const bad = await (await fetch(`${base}&before=-3`)).json();
    assert.equal(bad.firstTurn, 5);
  }
);
