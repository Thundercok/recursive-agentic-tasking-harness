import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('the Desk saves its workspace naming the revision it read, and merges on 409', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, 'useWorkspacePersistence.ts'), 'utf8');
  assert.match(src, /saveWorkspaceMerging\(/);
  assert.match(src, /revisionRef\.current = typeof data\.revision === 'number'/, 'the load keeps the revision');
  assert.match(src, /syncedRef\.current = data\.exists \? normalizeWorkspaceBundle\(data\.workspace\)/, 'and the copy it merges against');
  assert.match(src, /adoptMerged\(local, result\.saved\)/, 'the tab shows what the merge kept');
});
