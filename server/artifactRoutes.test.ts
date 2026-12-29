import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveAllowedArtifactPath } from './artifactRoutes.ts';

test('resolveAllowedArtifactPath blocks traversal, outside paths, and secret dotfiles', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-art-sec-'));
  try {
    const okFile = path.join(tmpRoot, 'notes.md');
    fs.writeFileSync(okFile, '# Hello\n');
    const envFile = path.join(tmpRoot, '.env');
    fs.writeFileSync(envFile, 'SECRET=1\n');

    const allowed = resolveAllowedArtifactPath(okFile, [tmpRoot]);
    assert.equal(allowed.ok, true);

    const relAllowed = resolveAllowedArtifactPath('notes.md', [tmpRoot]);
    assert.equal(relAllowed.ok, true);

    const traversal = resolveAllowedArtifactPath('../../etc/passwd', [tmpRoot]);
    assert.equal(traversal.ok, false);
    if (!traversal.ok) assert.equal(traversal.status, 403);

    const absoluteOutside = resolveAllowedArtifactPath('/etc/passwd', [tmpRoot]);
    assert.equal(absoluteOutside.ok, false);
    if (!absoluteOutside.ok) assert.equal(absoluteOutside.status, 403);

    const nullByte = resolveAllowedArtifactPath(`${okFile}\0.png`, [tmpRoot]);
    assert.equal(nullByte.ok, false);
    if (!nullByte.ok) assert.equal(nullByte.status, 400);

    const dotEnv = resolveAllowedArtifactPath(envFile, [tmpRoot]);
    assert.equal(dotEnv.ok, false);
    if (!dotEnv.ok) assert.equal(dotEnv.status, 403);

    // Symlink escape guard
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-art-out-'));
    try {
      const outsideFile = path.join(outsideDir, 'secret.txt');
      fs.writeFileSync(outsideFile, 'top-secret');
      const linkPath = path.join(tmpRoot, 'escape.txt');
      fs.symlinkSync(outsideFile, linkPath);
      const symRes = resolveAllowedArtifactPath(linkPath, [tmpRoot]);
      assert.equal(symRes.ok, false);
      if (!symRes.ok) assert.equal(symRes.status, 403);
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
