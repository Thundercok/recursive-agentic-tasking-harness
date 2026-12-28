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
  'the Desk gets the turns left per limit, and the health and settings of the chat it opens',
  { skip: !python && 'no .venv (run uv sync)' },
  async (t) => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-usage-'));
    const prev = process.env.RAT_STATE_DIR;
    process.env.RAT_STATE_DIR = state;
    t.after(() => {
      if (prev === undefined) delete process.env.RAT_STATE_DIR;
      else process.env.RAT_STATE_DIR = prev;
      fs.rmSync(state, { recursive: true, force: true });
    });
    const executors = createRatCoreExecutors({ bin: python!, baseArgs: [], label: 'test' }, true);
    const seeded = await executors.runRatCorePython(
      [
        'from pathlib import Path',
        'from rat.config import load_config',
        'from rat.store import SessionTurn, WorkspaceStore',
        's = WorkspaceStore(load_config())',
        's.write_claude_limit(60.0, 40.0)',
        's.append_turn(Path(".").resolve(), SessionTurn.make("claude_code", "add a test", "Done.", "verified", model="sonnet"), chat_id="c-one")',
        'from rat.session import SessionConfig, SessionManager',
        'SessionManager(s, s.load_state()).set_config(Path(".").resolve(), "c-one", SessionConfig("claude", "sonnet", "plan", "high"), as_default=False)',
        'print("{}")',
      ].join('\n'),
      {},
      15000
    );
    assert.equal(seeded.ok, true);

    const app = express();
    registerRatCoreDiagnosticsRoutes(app, executors);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const vitals = await (await fetch(`${base}/api/rat/vitals`)).json();
    assert.equal(vitals.available, true, vitals.reason);
    assert.deepEqual(
      vitals.usage.map((p: { pool: string }) => p.pool),
      ['claude', 'agy-claude', 'agy-gemini']
    );
    assert.equal(vitals.usage[0].nowPct, 40);
    assert.equal(vitals.usage[0].nowTurns, null);

    const project = encodeURIComponent(path.basename(ROOT_DIR));
    const chat = await (await fetch(`${base}/api/rat/chat?project=${project}&chatId=c-one`)).json();
    assert.deepEqual(chat.setup, { agent: 'claude', model: 'sonnet', mode: 'plan', effort: 'high' });
    assert.deepEqual(chat.health, { level: 'ok', verdict: 'Chat is fine.', memoryPct: null, onTrackPct: 100 });
  }
);

test(
  'of two chats with the same id in one repo, the Desk opens the one used last',
  { skip: !python && 'no .venv (run uv sync)' },
  async (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rat-two-chats-')));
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
        'import json, os, subprocess, sys, time',
        'from pathlib import Path',
        'from rat.config import load_config',
        'from rat.store import SessionTurn, WorkspaceStore',
        'root = Path(json.loads(sys.stdin.read())["dir"])',
        'repo, copy = root / "app", root / "app-copy"',
        'git = lambda *a: subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True, capture_output=True)',
        'repo.mkdir(); git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "x"); git("worktree", "add", "-q", str(copy))',
        's = WorkspaceStore(load_config())',
        'state = s.load_state()',
        'state.recent_projects = [str(repo), str(copy)]',
        's.save_state(state)',
        'for folder, said, age in ((repo, "old one", 1000), (copy, "new one", 0)):',
        '    s.append_turn(folder, SessionTurn.make("claude_code", said, "Done.", "verified"), chat_id="default")',
        '    at = time.time() - age',
        '    os.utime(s._chat_file(folder, "default"), (at, at))',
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
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/chat?project=app&chatId=default`;
    const chat = await (await fetch(url)).json();
    assert.equal(chat.messages[0].content, 'new one');
  }
);
