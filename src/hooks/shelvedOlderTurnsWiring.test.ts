import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel: string) => fs.readFileSync(path.join(import.meta.dirname, rel), 'utf8');

test('a shelved chat preview pages like an open chat: "N older turns" reads the page before the first one shown', () => {
  const ws = read('../components/WorkGraphWorkspace.tsx');
  // The preview reads the chat through the same hook as an open chat (last page + older pages)...
  assert.match(ws, /readChat\(shelvedChatId, shelvedChatRepo\)/);
  assert.match(ws, /onLoadOlder=\{shelvedChatId \? handleLoadOlderShelved : undefined\}/);
  assert.match(ws, /loadOlderTurns\(shelvedChatId, shelvedChatRepo\)/);
  // ...not a one-off read of the last 40 turns that drops the paging fields.
  assert.doesNotMatch(ws, /\[targetKey\]: \{ content: '', messages: data\.messages/);
  const view = read('../components/PastChatView.tsx');
  assert.match(view, /<OlderTurnsButton/);
  assert.match(view, /scrollTop = el\.scrollHeight - pending\.fromBottom/, 'the turn in view stays where it was');
  const sheet = read('../components/DeepChatSheet.tsx');
  assert.match(sheet, /<OlderTurnsButton/, 'one button for both views');
});
