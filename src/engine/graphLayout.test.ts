import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFitViewport,
  computeGraphLayout,
  matchesGraphFilter,
} from './graphLayout';
import { SAMPLE_GRAPHS } from './sampleGraphs';
import type { TreeData } from './treeView';

test('computeGraphLayout assigns topological layers and non-overlapping coordinates for diamond DAGs', () => {
  const layout = computeGraphLayout(SAMPLE_GRAPHS[0].tree);

  // Group headers become bounding frames, not overlapping node cards
  assert.equal(layout.groups.length, 2);
  assert.equal(layout.nodeMap['root'].layer, 0);
  assert.equal(layout.nodeMap['v1'].layer, 1);
  assert.equal(layout.nodeMap['v2'].layer, 2);
  assert.equal(layout.nodeMap['s1'].layer, 1);
  assert.equal(layout.nodeMap['s2'].layer, 2);
  assert.equal(layout.nodeMap['s3'].layer, 3);
  assert.equal(layout.nodeMap['merge'].layer, 4);

  // Verify zero pairwise overlap among all rendered nodes
  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      const a = layout.nodes[i];
      const b = layout.nodes[j];
      const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
      const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
      assert.equal(overlapX && overlapY, false, `Nodes ${a.id} and ${b.id} overlap`);
    }
  }

  // Critical path must pass through the heaviest chain (root -> s1 -> s2 -> s3 -> merge)
  assert.deepEqual(layout.metrics.criticalPathIds, ['root', 's1', 's2', 's3', 'merge']);
  assert.equal(layout.nodeMap['s2'].isCriticalPath, true);
  assert.equal(layout.nodeMap['v1'].isCriticalPath, false);
});

test('computeGraphLayout handles cycles safely without infinite recursion', () => {
  const cyclicTree: TreeData = {
    id: 'cyc1234',
    goal: 'cyclic safety test',
    status: 'failed',
    root: { id: 'root', goal: 'cyclic safety test', status: 'done' },
    nodes: [
      { id: 'a', goal: 'step a', depends_on: ['b'], status: 'failed' },
      { id: 'b', goal: 'step b', depends_on: ['a'], status: 'failed' },
    ],
    budget: { max_usd: 1, max_tokens: 100000, spent_usd: 0, spent_tokens: 0, calls: 0 },
  };
  const layout = computeGraphLayout(cyclicTree);
  assert.equal(layout.nodes.length, 3);
  assert.ok(layout.bounds.width > 0);
  assert.ok(layout.bounds.height > 0);
});

test('computeFitViewport centers bounds and clamps scale sensibly', () => {
  const layout = computeGraphLayout(SAMPLE_GRAPHS[0].tree);
  const vp = computeFitViewport(layout.bounds, 1000, 620);
  assert.ok(vp.scale >= 0.35 && vp.scale <= 1.12);
  assert.ok(Number.isFinite(vp.x) && Number.isFinite(vp.y));
});

test('matchesGraphFilter filters by status, critical path, and search query', () => {
  const layout = computeGraphLayout(SAMPLE_GRAPHS[1].tree);
  assert.equal(matchesGraphFilter(layout.nodeMap['c2'], 'failed', ''), true);
  assert.equal(matchesGraphFilter(layout.nodeMap['c1'], 'failed', ''), false);
  assert.equal(matchesGraphFilter(layout.nodeMap['c2'], 'all', 'pop_turns'), true);
  assert.equal(matchesGraphFilter(layout.nodeMap['c2'], 'all', 'nonexistent'), false);
  assert.equal(matchesGraphFilter(layout.nodeMap['c2'], 'critical', ''), true);
});
