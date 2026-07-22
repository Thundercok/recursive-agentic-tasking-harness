import test from 'node:test';
import assert from 'node:assert/strict';
import {
  eventLine,
  headerParts,
  mergeEvents,
  orderedNodes,
  spendLabel,
  treeRoute,
  treeSpend,
  type TreeData,
} from './treeView.ts';

const tree: TreeData = {
  id: 'abc123def0',
  goal: 'fix it',
  status: 'running',
  phase: 'leaves',
  root: { id: 'root', goal: 'fix it', status: 'failed', calls: 1, tokens: 41000, lane: 'claude' },
  nodes: [
    { id: 'b', goal: 'ui', group: true, status: 'running' },
    { id: 'a', goal: 'flag', status: 'done', calls: 1, cost_usd: 0.042, lane: 'openrouter' },
    { id: 'b1', goal: 'show', parent: 'b', status: 'running' },
  ],
  budget: { max_usd: 2, max_tokens: 4_000_000, spent_usd: 0.41, spent_tokens: 42000, calls: 2 },
};

test('rows: the root first, then each group followed by its children', () => {
  assert.deepEqual(orderedNodes(tree).map((n) => n.id), ['root', 'b', 'b1', 'a']);
});

test('quota lanes show tokens, pay-per-token lanes show dollars, nothing before a call', () => {
  assert.equal(spendLabel(tree.root), '41k');
  assert.equal(spendLabel(tree.nodes[1]), '$0.04');
  assert.equal(spendLabel(tree.nodes[2]), '');
});

test('the header says the state as words and counts the steps', () => {
  assert.deepEqual(headerParts(tree), ['tree abc123def0', 'running', 'running steps 1/2', '$0.41 of $2.00']);
  assert.deepEqual(headerParts({ ...tree, status: 'paused' }).slice(1), ['paused for quota', '$0.41 of $2.00']);
});

test('polled events merge in seq order without repeats', () => {
  const a = [{ seq: 1, kind: 'tree_start' }, { seq: 2, kind: 'node_start', node: 'root' }];
  const merged = mergeEvents(a, [{ seq: 2, kind: 'node_start', node: 'root' }, { seq: 3, kind: 'node_end', node: 'root', status: 'failed' }]);
  assert.deepEqual(merged.map((e) => e.seq), [1, 2, 3]);
  assert.equal(eventLine(merged[2]), 'root failed');
  assert.equal(eventLine({ seq: 1, kind: 'tree_start', goal: '', detail: 'fix it' }), 'tree started: fix it');
  assert.equal(eventLine({ seq: 4, kind: 'needs_you', node: 'a', detail: 'dollar cap reached' }), 'a needs you: dollar cap reached');
});

test('the list shows dollars for a paid tree and tokens for a quota-only one', () => {
  assert.equal(treeSpend({ spent_usd: 0.086, spent_tokens: 246000 }), '$0.09');
  assert.equal(treeSpend({ spent_usd: 0, spent_tokens: 114000 }), '114k tokens');
  assert.equal(treeSpend({ spent_usd: 0, spent_tokens: 0 }), '$0.00');
});

test('the viewer answers #/trees and #/trees/<id> only', () => {
  assert.equal(treeRoute('#/trees'), '');
  assert.equal(treeRoute('#/trees/abc123def0'), 'abc123def0');
  assert.equal(treeRoute('#/trees/../x'), null);
  assert.equal(treeRoute(''), null);
});
