import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { projectFolder, registerArtifactRoutes, resolveAllowedArtifactPath } from './artifactRoutes.ts';

async function serve(roots: string[] | undefined, run: (base: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  registerArtifactRoutes(app, roots);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('a file in a folder whose path has a dot-folder downloads, as RAT attachments under ~/.local/state do', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-dl-'));
  const attachments = path.join(base, '.local', 'state', 'rat', 'attachments');
  fs.mkdirSync(attachments, { recursive: true });
  const file = path.join(attachments, 'report.txt');
  fs.writeFileSync(file, 'hello');
  try {
    await serve([attachments], async (url) => {
      const res = await fetch(`${url}/api/rat/download?path=${encodeURIComponent(file)}`);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'hello');
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a page number too large for Python is no error that shows the helper script', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-pdf-'));
  const file = path.join(base, 'a.pdf');
  fs.writeFileSync(file, '%PDF-1.4\n%%EOF\n');
  try {
    await serve([base], async (url) => {
      const res = await fetch(`${url}/api/rat/preview?page=1000000000000000000000&path=${encodeURIComponent(file)}`);
      const body = await res.text();
      assert.ok(!body.includes('import base64'), body.slice(0, 200));
      assert.equal(res.status, 200);
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a project is found by an accented name and where it was added by path', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-proj-'));
  const bases = path.join(home, 'Github');
  fs.mkdirSync(path.join(bases, 'đồ-án'), { recursive: true });
  fs.mkdirSync(path.join(bases, 'app+v2'), { recursive: true });
  const added = path.join(home, 'code', 'my-app');
  fs.mkdirSync(added, { recursive: true });
  const state = path.join(home, 'state');
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, 'wakeup_state.json'), JSON.stringify({ recent_projects: [added] }));
  const env = { RAT_PROJECTS_DIR: bases, RAT_STATE_DIR: state } as NodeJS.ProcessEnv;
  try {
    assert.equal(projectFolder('đồ-án', env), path.join(bases, 'đồ-án'));
    assert.equal(projectFolder('app+v2', env), path.join(bases, 'app+v2'));
    assert.equal(projectFolder('my-app', env), added);
    assert.equal(projectFolder('../etc', env), undefined);
    assert.equal(projectFolder('nope', env), undefined);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a path relative to a project RAT cannot find opens nothing, not the file of that name in the app folder', async () => {
  await serve(undefined, async (url) => {
    const res = await fetch(`${url}/api/rat/download?project=no-such-project-xyz&path=README.md`);
    assert.equal(res.status, 404);
  });
});

test('git config, netrc and private keys inside a readable folder stay hidden', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-sec-'));
  try {
    for (const rel of ['.git/config', '.netrc', '.pypirc', '.git-credentials', 'id_ecdsa', 'server.pem', 'service-account-prod.json', '.docker/config.json']) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), 'secret');
      assert.equal(resolveAllowedArtifactPath(path.join(root, rel), [root]).ok, false, rel);
    }
    fs.writeFileSync(path.join(root, 'deck.key'), 'keynote');
    assert.equal(resolveAllowedArtifactPath(path.join(root, 'deck.key'), [root]).ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
