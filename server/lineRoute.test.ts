import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreDiagnosticsRoutes } from './ratCoreDiagnosticsRoutes.ts';
import { ROOT_DIR } from './env.ts';
import { createRatCoreExecutors, venvPython } from './ratCoreExecutors.ts';
import type { LineProject } from '../src/engine/line.ts';

type LineResponse = { available: boolean; reason?: string; projects: LineProject[] };

async function get(t: { after: (fn: () => unknown) => void }, hasRat: boolean): Promise<LineResponse> {
  const app = express();
  registerRatCoreDiagnosticsRoutes(
    app,
    createRatCoreExecutors({ bin: venvPython(ROOT_DIR) ?? 'python3', baseArgs: [], label: 'test' }, hasRat)
  );
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/line`);
  assert.equal(res.status, 200);
  return (await res.json()) as LineResponse;
}

test(
  '/api/rat/line serves per-repo 5-step counts and jobs from RAT store',
  { skip: !venvPython(ROOT_DIR) && 'no .venv (run uv sync)' },
  async (t) => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-line-'));
    // HOME and CLAUDE_CONFIG_DIR too: the line also holds the chats of Claude Code and Antigravity on this machine
    const own = { RAT_STATE_DIR: state, HOME: state, CLAUDE_CONFIG_DIR: state };
    const prev = Object.keys(own).map((name) => [name, process.env[name]] as const);
    Object.assign(process.env, own);
    t.after(() => {
      for (const [name, value] of prev) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      fs.rmSync(state, { recursive: true, force: true });
    });

    const seed = createRatCoreExecutors({ bin: venvPython(ROOT_DIR)!, baseArgs: [], label: 'venv' }, true);
    const seeded = await seed.runRatCorePython(
      [
        'from pathlib import Path',
        'from rat.config import load_config',
        'from rat.flow import FlowResult, Step',
        'from rat.store import SessionTurn, WorkspaceStore',
        's = WorkspaceStore(load_config())',
        'p = Path(".").resolve()',
    's.record_project_visit(p, s.load_state())',  // as a real turn does: a worktree is found by it
        's.append_turn(p, SessionTurn.make("claude_code", "fix check", "Ready.\\n<ask>\\nShip it?\\n1. Yes *\\n2. No\\n</ask>", "verified", model="sonnet"), chat_id="c-ask")',
        's.append_flow(p, "c-ask", FlowResult("proven", "", (Step("do", True, ""), Step("continue", True, ""), Step("rules", True, ""), Step("check", True, ""), Step("fix", True, ""), Step("check", True, ""), Step("prove", True, "")), True, False, "proven"), tokens=10, check_seconds=1.2)',
        'print("{}")',
      ].join('\n'),
      {},
      15000
    );
    assert.equal(seeded.ok, true);

    const data = await get(t, true);
    assert.equal(data.available, true);
    assert.ok(data.projects.length >= 1);
    // In a worktree the project is the repo it belongs to.
    const gitDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: ROOT_DIR, encoding: 'utf8' }).trim();
    const repo = data.projects.find((p) => p.project === path.basename(path.dirname(gitDir)));
    assert.ok(repo);
    assert.equal(repo.counts.turns, 1);
    assert.equal(repo.counts.limit, 1);
    assert.equal(repo.counts.toRules, 1);
    assert.equal(repo.counts.toCheck, 1);
    assert.equal(repo.counts.red, 1);
    assert.equal(repo.counts.toProve, 1);
    assert.equal(repo.counts.proven, 1);
    assert.equal(repo.jobs.length, 1);
    assert.equal(repo.jobs[0].state, 'needs_you');
    assert.equal(repo.jobs[0].step, 'you');
    assert.equal(repo.jobs[0].question, 'Ship it?');
  }
);

test('/api/rat/line reports unavailable cleanly when RAT core is missing', async (t) => {
  const data = await get(t, false);
  assert.equal(data.available, false);
  assert.ok(data.reason);
  assert.deepEqual(data.projects, []);
});
