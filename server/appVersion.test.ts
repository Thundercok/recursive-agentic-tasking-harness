import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAppVersion } from './appVersion.ts';
import { ROOT_DIR } from './env.ts';

test('the Web Desk and the rat package carry one version', () => {
  const py = /^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(ROOT_DIR, 'pyproject.toml'), 'utf8'))?.[1];
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version;
  assert.ok(py);
  assert.equal(pkg, py);
  assert.equal(readAppVersion(), py);
});

test('without pyproject.toml the version comes from package.json, then 0.0.0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratver-'));
  assert.equal(readAppVersion(dir), '0.0.0');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '9.9.9' }));
  assert.equal(readAppVersion(dir), '9.9.9');
  fs.rmSync(dir, { recursive: true, force: true });
});
