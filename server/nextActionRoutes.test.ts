import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { ROOT_DIR } from './env.ts';
import { registerNextActionRoutes } from './nextActionRoutes.ts';
import { createRatCoreExecutors, venvPython } from './ratCoreExecutors.ts';

interface Answer {
  available?: boolean;
  reason?: string;
  ok?: boolean;
  error?: string;
  action?: { key: string; kind: string; repo: string; ahead: number } | null;
}

async function serve(t: { after: (fn: () => unknown) => void }, hasRat: boolean) {
  const app = express();
  app.use(express.json());
  registerNextActionRoutes(
    app,
    createRatCoreExecutors({ bin: venvPython(ROOT_DIR) ?? 'python3', baseArgs: [], label: 'test' }, hasRat)
  );
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/next`;
  return {
    get: async (project: string) => (await (await fetch(`${url}?project=${project}`)).json()) as Answer,
    post: async (body: unknown) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: (await res.json()) as Answer };
    },
  };
}

test('/api/rat/next offers a push, asks for a yes, then runs it', { skip: !venvPython(ROOT_DIR) && 'no .venv (run uv sync)' }, async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rat-next-')));
  const prev = process.env.RAT_STATE_DIR;
  process.env.RAT_STATE_DIR = path.join(tmp, 'state');
  t.after(() => {
    if (prev === undefined) delete process.env.RAT_STATE_DIR;
    else process.env.RAT_STATE_DIR = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const app = path.join(tmp, 'app');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: app,
      encoding: 'utf8',
    }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(tmp, 'app.git')]);
  fs.mkdirSync(app);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'first');
  git('remote', 'add', 'origin', path.join(tmp, 'app.git'));
  git('push', '-qu', 'origin', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'second');
  const seed = createRatCoreExecutors({ bin: venvPython(ROOT_DIR)!, baseArgs: [], label: 'venv' }, true);
  const seeded = await seed.runRatCorePython(
    [
      'import json, sys',
      'from pathlib import Path',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      's = WorkspaceStore(load_config())',
      's.record_project_visit(Path(json.loads(sys.stdin.read())["app"]), s.load_state())',
      'print("{}")',
    ].join('\n'),
    { app },
    15000
  );
  assert.equal(seeded.ok, true);

  const api = await serve(t, true);
  const { available, action } = await api.get('app');
  assert.equal(available, true);
  assert.equal(action?.kind, 'push');
  assert.equal(action?.ahead, 1);

  const unconfirmed = await api.post({ project: 'app', key: action!.key });
  assert.equal(unconfirmed.data.ok, false);
  assert.equal(git('rev-list', '--count', 'origin/main..HEAD'), '1');

  const done = await api.post({ project: 'app', key: action!.key, confirmed: true });
  assert.equal(done.data.ok, true, done.data.error);
  assert.equal(git('rev-list', '--count', 'origin/main..HEAD'), '0');
  assert.equal((await api.get('app')).action, null);
});

test('/api/rat/next refuses a request without a repo or a well-formed key', async (t) => {
  const api = await serve(t, false);
  for (const body of [{}, { project: 'app' }, { project: 'app', key: '../../x' }, { key: '0123456789abcdef' }]) {
    assert.equal((await api.post(body)).status, 400);
  }
});

test('/api/rat/next has nothing to offer without RAT', async (t) => {
  const data = await (await serve(t, false)).get('app');
  assert.equal(data.available, false);
  assert.equal(data.action, null);
  assert.ok(data.reason);
});
