import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readWorkspaceFile } from './localStore.ts';

test('an unreadable workspace file is kept before the browser copy replaces it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-ws-'));
  try {
    const file = path.join(dir, '.rat_workspace.json');
    fs.writeFileSync(file, '{"projects": [ {"id": "p1", "name": "half-written');
    assert.equal(readWorkspaceFile(file), null);
    const kept = fs.readdirSync(dir).filter((f) => f.startsWith('.rat_workspace.json.unreadable-'));
    assert.equal(kept.length, 1);
    assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), fs.readFileSync(file, 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing workspace file reads as missing and keeps nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-ws-'));
  try {
    assert.equal(readWorkspaceFile(path.join(dir, '.rat_workspace.json')), null);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
