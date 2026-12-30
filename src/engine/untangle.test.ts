import test from 'node:test';
import assert from 'node:assert/strict';
import { openGraphActions, parseGraphChatActions } from './graphChatActions.ts';
import { chatNames, isUntangleChat, untangleDraft, untangleTitle } from './untangle.ts';
import { deriveCleanNodeTitle } from './workGraph.ts';

const nodes = new Map([
  ['c-1', { id: 'c-1', repoId: 'app', title: 'Fix login', status: 'needs_you' as const, needsYouQuestion: 'Which one?' }],
  ['c-2', { id: 'c-2', repoId: 'app', title: 'Docs', status: 'pinned' as const }],
  ['c-3', { id: 'c-3', repoId: 'app', title: 'Docs', status: 'pinned' as const }],
]);
const names = chatNames(nodes);
const all = [...nodes.values()];

test('the message names chats, and shows an id only where two chats have one name', () => {
  const draft = untangleDraft({ repoId: 'app', waiting: [all[0]], open: all, names });
  assert.match(draft, /- "Fix login": Which one\?/);
  assert.doesNotMatch(draft, /c-1/);
  assert.match(draft, /- "Docs \(c-2\)"/);
  assert.equal(draft.match(/Fix login/g)?.length, 1);
  assert.deepEqual(parseGraphChatActions(draft), [], 'the message itself proposes nothing');
});

test('the chat it becomes is known by its name', () => {
  const title = deriveCleanNodeTitle(untangleDraft({ repoId: 'app', waiting: [], open: all, names }));
  assert.equal(title, untangleTitle('app'));
  assert.equal(isUntangleChat({ title, repoId: 'app' }), true);
  assert.equal(isUntangleChat({ title: 'Untangle the login code', repoId: 'app' }), false);
});

test('proposals that name chats reach them, one that names no single chat does nothing', () => {
  const reply = `\`\`\`rat-graph
[{"action":"done","chat":"Fix login"},{"action":"bin","chat":"Docs (c-3)"},{"action":"bin","chat":"Docs"},
 {"action":"group","title":"Writing","chats":["Docs (c-2)","c-3","gone"]}]
\`\`\``;
  assert.deepEqual(openGraphActions(parseGraphChatActions(reply), nodes), [
    { action: 'done', nodeId: 'c-1' },
    { action: 'bin', nodeId: 'c-3' },
    { action: 'group', title: 'Writing', nodeIds: ['c-2', 'c-3'] },
  ]);
});
