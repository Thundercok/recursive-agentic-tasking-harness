import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { backendRevision } from './buildRevision.ts';

test('backend revision reflects executable code only', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'rat-revision-'));
  try {
    mkdirSync(path.join(root, 'server'));
    mkdirSync(path.join(root, 'rat'));
    writeFileSync(path.join(root, 'server.ts'), 'server');
    writeFileSync(path.join(root, 'rat', 'model.py'), 'old');
    const old = backendRevision(root);
    writeFileSync(path.join(root, 'server', 'model.test.ts'), 'test');
    assert.equal(backendRevision(root), old);
    writeFileSync(path.join(root, 'rat', 'model.py'), 'new');
    assert.notEqual(backendRevision(root), old);
  } finally { rmSync(root, {recursive: true, force: true}); }
});
