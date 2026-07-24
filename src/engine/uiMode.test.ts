import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAttentionCount,
  detectDefaultUiMode,
  filterRunsBySuperviseTab,
  filterStepNodes,
  findIssueNodeIds,
  formatActivityTimeline,
  getAdjacentNodeIds,
  inferNeedsYouGateKind,
  pickNextAttentionRun,
  pickNextIssueNodeId,
  readSavedUiMode,
  resolveInitialUiMode,
  writeSavedUiMode,
} from './uiMode';
import type { UnifiedRunItem } from './runsModel';
import type { TreeData } from './treeView';

function makeRun(id: string, status: UnifiedRunItem['status'], isSample = false): UnifiedRunItem {
  return {
    id,
    kind: isSample ? 'sample' : 'tree',
    title: id,
    status,
    statusLabel: status,
    updatedAt: 1,
    stepsDone: 0,
    stepsTotal: 1,
    spendText: '',
    isSample,
  };
}

function makeTree(statuses: Array<{ id: string; status: string }>): TreeData {
  return {
    id: 'abcd1234',
    goal: 'Test goal',
    status: 'needs_you',
    phase: 'run',
    root: { id: 'root', goal: 'Test goal', status: 'running', group: true },
    nodes: statuses.map((s) => ({ id: s.id, goal: `Goal for ${s.id}`, status: s.status })),
    budget: { max_usd: 10, max_tokens: 100000, spent_usd: 0, spent_tokens: 0, calls: 0 },
  };
}

test('detectDefaultUiMode picks supervise on coarse-pointer tablets and author on desktop', () => {
  assert.equal(detectDefaultUiMode({ coarsePointer: true, viewportWidth: 820 }), 'supervise');
  assert.equal(detectDefaultUiMode({ coarsePointer: true, viewportWidth: 1180 }), 'supervise');
  assert.equal(detectDefaultUiMode({ coarsePointer: false, viewportWidth: 1440 }), 'author');
  assert.equal(detectDefaultUiMode({ coarsePointer: true, viewportWidth: 390 }), 'author');
});

test('resolveInitialUiMode honors saved preference over hardware default', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  assert.equal(readSavedUiMode(mockStorage), null);
  assert.equal(
    resolveInitialUiMode({ coarsePointer: true, viewportWidth: 820 }, mockStorage),
    'supervise'
  );

  writeSavedUiMode('author', mockStorage);
  assert.equal(readSavedUiMode(mockStorage), 'author');
  assert.equal(
    resolveInitialUiMode({ coarsePointer: true, viewportWidth: 820 }, mockStorage),
    'author'
  );

  writeSavedUiMode('supervise', mockStorage);
  assert.equal(
    resolveInitialUiMode({ coarsePointer: false, viewportWidth: 1440 }, mockStorage),
    'supervise'
  );
});

test('computeAttentionCount counts needs_you and failed runs', () => {
  const runs = [
    makeRun('r1', 'needs_you'),
    makeRun('r2', 'failed'),
    makeRun('r3', 'running'),
    makeRun('r4', 'done'),
    makeRun('sample:1', 'needs_you', true),
  ];
  assert.equal(computeAttentionCount(runs), 2);
  assert.equal(computeAttentionCount([makeRun('sample:1', 'needs_you', true)]), 1);
});

test('filterRunsBySuperviseTab and pickNextAttentionRun triage blocked runs accurately', () => {
  const runs = [
    makeRun('r1', 'needs_you'),
    makeRun('r2', 'failed'),
    makeRun('r3', 'running'),
    makeRun('r4', 'paused'),
    makeRun('r5', 'done'),
  ];
  assert.deepEqual(
    filterRunsBySuperviseTab(runs, 'all').map((r) => r.id),
    ['r1', 'r2', 'r3', 'r4', 'r5']
  );
  assert.deepEqual(
    filterRunsBySuperviseTab(runs, 'attention').map((r) => r.id),
    ['r1', 'r2']
  );
  assert.deepEqual(
    filterRunsBySuperviseTab(runs, 'active').map((r) => r.id),
    ['r1', 'r3', 'r4']
  );

  assert.equal(pickNextAttentionRun(runs, 'r5')?.id, 'r1');
  assert.equal(pickNextAttentionRun(runs, 'r1')?.id, 'r2');
  assert.equal(pickNextAttentionRun([makeRun('r1', 'needs_you')], 'r1'), null);
});

test('inferNeedsYouGateKind detects budget, quota, and question prompts', () => {
  assert.equal(inferNeedsYouGateKind('Budget cap reached ($2.00). Raise cap?'), 'budget');
  assert.equal(inferNeedsYouGateKind('5h quota exhausted on agy-claude'), 'quota');
  assert.equal(inferNeedsYouGateKind('Should we use SIGTERM or SIGKILL?'), 'question');
  assert.equal(inferNeedsYouGateKind(null), 'question');
});

test('formatActivityTimeline orders newest first and resolves step titles', () => {
  const tree = makeTree([
    { id: 's1', status: 'done' },
    { id: 's2', status: 'needs_you' },
  ]);
  const items = formatActivityTimeline(
    [
      { seq: 1, kind: 'tree_start', detail: 'Boot' },
      { seq: 2, kind: 'node_end', node: 's1', status: 'done', detail: '12s' },
      { seq: 3, kind: 'needs_you', node: 's2', detail: 'Proceed with migration?' },
    ],
    tree
  );
  assert.deepEqual(
    items.map((i) => [i.seq, i.label, i.nodeId, i.nodeTitle, i.tone]),
    [
      [3, 'Needs you', 's2', 'Goal for s2', 'warning'],
      [2, 'Step finished', 's1', 'Goal for s1', 'muted'],
      [1, 'Run started', null, null, 'muted'],
    ]
  );
});

test('findIssueNodeIds prioritizes needs_you ahead of failed and pickNextIssueNodeId cycles', () => {
  const tree = makeTree([
    { id: 'n1', status: 'done' },
    { id: 'n2', status: 'failed' },
    { id: 'n3', status: 'needs_you' },
    { id: 'n4', status: 'failed' },
  ]);
  assert.deepEqual(findIssueNodeIds(tree), ['n3', 'n2', 'n4']);
  assert.equal(pickNextIssueNodeId(tree, null), 'n3');
  assert.equal(pickNextIssueNodeId(tree, 'n3'), 'n2');
  assert.equal(pickNextIssueNodeId(tree, 'n2'), 'n4');
  assert.equal(pickNextIssueNodeId(tree, 'n4'), 'n3');
  assert.equal(pickNextIssueNodeId(tree, 'n1'), 'n3');
});

test('filterStepNodes partitions steps into issues, active, and done', () => {
  const nodes = [
    { id: 'a', status: 'needs_you' },
    { id: 'b', status: 'failed' },
    { id: 'c', status: 'running' },
    { id: 'd', status: 'waiting' },
    { id: 'e', status: 'done' },
    { id: 'f', status: 'skipped' },
  ];
  assert.deepEqual(
    filterStepNodes(nodes, 'all').map((n) => n.id),
    ['a', 'b', 'c', 'd', 'e', 'f']
  );
  assert.deepEqual(
    filterStepNodes(nodes, 'issues').map((n) => n.id),
    ['a', 'b']
  );
  assert.deepEqual(
    filterStepNodes(nodes, 'active').map((n) => n.id),
    ['a', 'c', 'd']
  );
  assert.deepEqual(
    filterStepNodes(nodes, 'done').map((n) => n.id),
    ['e', 'f']
  );
});

test('getAdjacentNodeIds navigates cleanly across renderable root and leaf steps, skipping collapsed groups', () => {
  const tree = makeTree([
    { id: 's1', status: 'done' },
    { id: 's2', status: 'needs_you' },
    { id: 's3', status: 'waiting' },
  ]);
  tree.nodes.splice(0, 0, {
    id: 'g1',
    goal: 'Group 1',
    status: 'done',
    group: true,
    parent: 'root',
    depends_on: [],
  });
  tree.nodes[1].parent = 'g1';
  assert.deepEqual(getAdjacentNodeIds(tree, 'root'), {
    prevId: null,
    nextId: 's1',
    index: 1,
    total: 4,
  });
  assert.deepEqual(getAdjacentNodeIds(tree, 's2'), {
    prevId: 's1',
    nextId: 's3',
    index: 3,
    total: 4,
  });
  assert.deepEqual(getAdjacentNodeIds(tree, 's3'), {
    prevId: 's2',
    nextId: null,
    index: 4,
    total: 4,
  });
});

