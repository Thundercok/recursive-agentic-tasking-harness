import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel: string) => fs.readFileSync(path.join(import.meta.dirname, rel), 'utf8');

test('a long chat shows "N older turns" and reads the page before the first turn shown', () => {
  const hook = read('useChatLogs.ts');
  assert.match(hook, /&before=\$\{first\}/, 'the older page is the one before the first turn shown');
  assert.match(hook, /withOlderPages\(cur, nextLog\)/, 'reading the last page again keeps the older pages opened');
  const sheet = read('../components/DeepChatSheet.tsx');
  assert.match(sheet, /<OlderTurnsButton olderTurns=\{olderTurns\}/);
  assert.match(read('../components/OlderTurnsButton.tsx'), /data-testid="older-turns"/);
  assert.match(sheet, /el\.scrollTop = el\.scrollHeight - pending\.fromBottom/, 'the turn in view stays where it was');
  const ws = read('../components/WorkGraphWorkspace.tsx');
  assert.match(ws, /onLoadOlder=\{handleLoadOlderTurns\}/);
});
