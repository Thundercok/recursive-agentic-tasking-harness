import assert from 'node:assert/strict';
import test from 'node:test';
import { openGraphActions, parseGraphChatActions, summarizeGraphAction, withoutGraphBlocks } from './graphChatActions.ts';

test('parses valid rat-graph action block and ignores invalid entries', () => {
  const md = `Here is how I would MVC it:

\`\`\`rat-graph
[
  { "action": "group", "title": "Model", "nodeIds": ["n1", "n2"] },
  { "action": "rename", "nodeId": "n3", "title": "Controller hub" },
  { "action": "done", "nodeId": "n4" },
  { "action": "bogus", "nodeId": "n5" },
  { "action": "group", "title": "", "nodeIds": ["n6"] }
]
\`\`\`
`;
  const actions = parseGraphChatActions(md);
  assert.equal(actions.length, 3);
  assert.deepEqual(actions[0], { action: 'group', title: 'Model', nodeIds: ['n1', 'n2'] });
  assert.deepEqual(actions[1], { action: 'rename', nodeId: 'n3', title: 'Controller hub' });
  assert.deepEqual(actions[2], { action: 'done', nodeId: 'n4' });
  assert.equal(summarizeGraphAction(actions[0]), 'Group 2 → "Model"');
});

test('returns empty array on malformed JSON or missing block', () => {
  assert.deepEqual(parseGraphChatActions('just plain text'), []);
  assert.deepEqual(parseGraphChatActions('```rat-graph\n{broken\n```'), []);
});

test('only what still changes something is offered, with the names of the steps', () => {
  const nodes = new Map([
    ['a', { title: 'Hi', status: 'pinned' as const }],
    ['b', { title: 'Old', status: 'done' as const }],
  ]);
  const open = openGraphActions(
    [
      { action: 'bin', nodeId: 'a' },
      { action: 'done', nodeId: 'b' },
      { action: 'done', nodeId: 'in-the-bin' },
      { action: 'shelve', nodeId: 'b' },
      { action: 'group', title: 'G', nodeIds: ['a', 'gone'] },
    ],
    nodes,
    new Set(['b'])
  );
  assert.deepEqual(open.map((a) => summarizeGraphAction(a, nodes)), ['Bin "Hi"', 'Group 1 → "G"']);
});

test('the reply is shown without its action block', () => {
  assert.equal(withoutGraphBlocks('Clear these.\n\n```rat-graph\n[]\n```\n'), 'Clear these.');
});
