import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff } from './diffView';

test('parseUnifiedDiff classifies file headers, hunks, additions, deletions, and context', () => {
  const diff = [
    'diff --git a/src/auth.ts b/src/auth.ts',
    'index 1111111..2222222 100644',
    '--- a/src/auth.ts',
    '+++ b/src/auth.ts',
    '@@ -10,3 +10,4 @@ export function retry() {',
    ' const retries = 2;',
    '-const timeout = 1000;',
    '+const timeout = 2500;',
    '+const abortable = true;',
  ].join('\n');

  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.files, 1);
  assert.equal(parsed.additions, 2);
  assert.equal(parsed.deletions, 1);
  assert.equal(parsed.lines[0].kind, 'file');
  assert.equal(parsed.lines[4].kind, 'hunk');
  assert.equal(parsed.lines[5].kind, 'context');
  assert.equal(parsed.lines[6].kind, 'del');
  assert.equal(parsed.lines[7].kind, 'add');
  assert.equal(parsed.lines[8].kind, 'add');

  assert.deepEqual(parseUnifiedDiff('   '), {
    files: 0,
    additions: 0,
    deletions: 0,
    lines: [],
  });
});
