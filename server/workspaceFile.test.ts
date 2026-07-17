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

// Every GET /api/workspace (each page load) made another copy of the same unreadable file until
// the browser saved over it, so reloads filled the checkout with identical .unreadable-* files.
test('reading the same unreadable workspace file again keeps no second copy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-ws-'));
  try {
    const file = path.join(dir, '.rat_workspace.json');
    fs.writeFileSync(file, '{"projects": [ {"id": "p1"');
    for (let i = 0; i < 3; i += 1) {
      assert.equal(readWorkspaceFile(file), null);
      await new Promise((r) => setTimeout(r, 5)); // backup names carry the time
    }
    const kept = () => fs.readdirSync(dir).filter((f) => f.startsWith('.rat_workspace.json.unreadable-'));
    assert.equal(kept().length, 1);
    // A different broken file is still kept.
    fs.writeFileSync(file, 'garbage two');
    readWorkspaceFile(file);
    assert.equal(kept().length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
