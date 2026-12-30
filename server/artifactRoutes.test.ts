import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { attachmentHeader, defaultAllowedArtifactRoots, resolveAllowedArtifactPath } from './artifactRoutes.ts';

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

test('a link with an innocent name does not open the secret it points to', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-art-link-'));
  try {
    fs.writeFileSync(path.join(root, '.env.local'), 'SECRET=1\n');
    fs.mkdirSync(path.join(root, '.ssh'));
    fs.writeFileSync(path.join(root, '.ssh', 'config'), 'Host x\n');
    fs.writeFileSync(path.join(root, 'plain.md'), 'hi\n');
    fs.symlinkSync('.env.local', path.join(root, 'notes.txt'));
    fs.symlinkSync('.ssh', path.join(root, 'keys'));
    fs.symlinkSync('plain.md', path.join(root, 'also-plain.md'));
    assert.equal(resolveAllowedArtifactPath('notes.txt', [root]).ok, false);
    assert.equal(resolveAllowedArtifactPath('keys/config', [root]).ok, false);
    assert.equal(resolveAllowedArtifactPath('also-plain.md', [root]).ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the folder ~/.rat, which other apps write to, cannot be read', () => {
  const file = path.join(os.homedir(), '.rat', 'config.json');
  assert.equal(resolveAllowedArtifactPath(file, defaultAllowedArtifactRoots()).ok, false);
});

test('a downloaded file keeps its Vietnamese name', () => {
  const header = attachmentHeader('Báo cáo "thực tập".docx');
  assert.match(header, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
  assert.equal(decodeURIComponent(header.split("UTF-8''")[1]), 'Báo cáo "thực tập".docx');
  assert.ok(!/[\r\n]/.test(attachmentHeader('a\r\nSet-Cookie: x.txt')));
  assert.ok(!/['()*]/.test(attachmentHeader("it's (1)*.txt").split("UTF-8''")[1]));
});
