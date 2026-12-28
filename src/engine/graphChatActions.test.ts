import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGraphChatActions, summarizeGraphAction } from './graphChatActions.ts';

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
