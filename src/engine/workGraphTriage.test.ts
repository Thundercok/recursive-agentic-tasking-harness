import test from 'node:test';
import assert from 'node:assert/strict';
import { splitUnifiedDiffByFile } from './diffView';
import {
  computeMinimapModel,
  filterRepoNodesForView,
  minimapPointToTransform,
  pickNextAfterResolve,
  resolveTriageQueue,
} from './workGraphTriage';
import { computeDagLayout, type WorkNode } from './workGraph';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

function makeNode(partial: Partial<WorkNode> & { id: string }): WorkNode {
  return {
    repoId: 'rat',
    parentIds: [],
    title: partial.id,
    summary: 'Summary',
    status: 'proven',
    step: 'you',
    agent: 'claude',
    files: [],
    updatedMinutesAgo: 5,
    createdOrder: 0,
    ...partial,
  };
}

test('splitUnifiedDiffByFile splits multi-file diffs and computes per-file +/- counts', () => {
  const multi = [
    'diff --git a/rat/cli.py b/rat/cli.py',
    '--- a/rat/cli.py',
    '+++ b/rat/cli.py',
    '@@ -90,4 +90,6 @@ def main():',
    '-    return 1',
    '+    return 3',
    '+    # rule gate',
    'diff --git a/tests/test_cli.py b/tests/test_cli.py',
    '--- a/tests/test_cli.py',
    '+++ b/tests/test_cli.py',
    '@@ -1,2 +1,4 @@',
    '+def test_exit_3():',
    '+    assert main() == 3',
  ].join('\n');

  const sections = splitUnifiedDiffByFile(multi);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].path, 'rat/cli.py');
  assert.equal(sections[0].additions, 2);
  assert.equal(sections[0].deletions, 1);
  assert.equal(sections[1].path, 'tests/test_cli.py');
  assert.equal(sections[1].additions, 2);
  assert.equal(sections[1].deletions, 0);

  assert.deepEqual(splitUnifiedDiffByFile(''), []);
});

test('filterRepoNodesForView keeps active frontier + 1-hop parents and hides deep settled history', () => {
  const nodes: WorkNode[] = [
    makeNode({ id: 'n1', status: 'proven', parentIds: [] }),
    makeNode({ id: 'n2', status: 'proven', parentIds: ['n1'] }),
    makeNode({ id: 'n3', status: 'needs_you', parentIds: ['n2'] }),
    makeNode({ id: 'n4', status: 'queued', parentIds: ['n3'] }),
  ];

  const all = filterRepoNodesForView(nodes, 'all');
  assert.equal(all.nodes.length, 4);
  assert.equal(all.hiddenSettledCount, 0);

  const frontier = filterRepoNodesForView(nodes, 'frontier');
  assert.deepEqual(
    frontier.nodes.map((n) => n.id),
    ['n2', 'n3', 'n4']
  );
  assert.equal(frontier.hiddenSettledCount, 1);
  // n2's parent n1 was filtered out, so n2 should become a clean root in frontier view
  assert.deepEqual(frontier.nodes[0].parentIds, []);

  // When a repo is 100% settled, frontier falls back to terminal leaf instead of empty canvas
  const settledOnly: WorkNode[] = [
    makeNode({ id: 's1', status: 'proven', parentIds: [] }),
    makeNode({ id: 's2', status: 'done', parentIds: ['s1'] }),
  ];
  const settledFrontier = filterRepoNodesForView(settledOnly, 'frontier');
  assert.deepEqual(
    settledFrontier.nodes.map((n) => n.id),
    ['s2']
  );
  assert.equal(settledFrontier.hiddenSettledCount, 1);
});

test('resolveTriageQueue and pickNextAfterResolve step smoothly across repos', () => {
  const waiting = [
    { repoId: 'rat', node: makeNode({ id: 'w1', repoId: 'rat', status: 'needs_you' }) },
    { repoId: 'beauty', node: makeNode({ id: 'w2', repoId: 'beauty', status: 'needs_you' }) },
    { repoId: 'dm', node: makeNode({ id: 'w3', repoId: 'dm', status: 'needs_you' }) },
  ];

  const pos = resolveTriageQueue(waiting, 'w2');
  assert.equal(pos.currentIndex, 1);
  assert.equal(pos.current?.node.id, 'w2');
  assert.equal(pos.prev?.node.id, 'w1');
  assert.equal(pos.next?.node.id, 'w3');

  // Resolving w2 advances to w3; resolving w3 wraps cleanly to w1
  assert.equal(pickNextAfterResolve(waiting, 'w2')?.node.id, 'w3');
  assert.equal(pickNextAfterResolve(waiting, 'w3')?.node.id, 'w1');
  assert.equal(pickNextAfterResolve([waiting[0]], 'w1'), null);
});

test('computeMinimapModel and minimapPointToTransform map canvas coordinates reversibly', () => {
  const ratNodes = SAMPLE_WORK_GRAPH_REPOS[0].nodes;
  const layout = computeDagLayout(ratNodes, {});
  const transform = { x: 40, y: 60, scale: 0.9 };
  const model = computeMinimapModel({
    nodes: layout.nodes,
    bounds: layout.bounds,
    transform,
    viewportWidth: 1200,
    viewportHeight: 800,
    mapWidth: 188,
    mapHeight: 112,
  });

  assert.equal(model.nodes.length, ratNodes.length);
  assert.ok(model.viewport.width > 12);
  assert.ok(model.viewport.height > 8);

  // Clicking the center of a projected node in the minimap centers that world node in the viewport
  const targetLayoutNode = layout.nodes[0];
  const targetMiniNode = model.nodes[0];
  const nextTransform = minimapPointToTransform({
    mapX: targetMiniNode.x + targetMiniNode.width / 2,
    mapY: targetMiniNode.y + targetMiniNode.height / 2,
    model,
    currentScale: transform.scale,
    viewportWidth: 1200,
    viewportHeight: 800,
  });

  const expectedWorldX = targetLayoutNode.x + targetLayoutNode.width / 2;
  const expectedWorldY = targetLayoutNode.y + targetLayoutNode.height / 2;
  const centeredScreenX = expectedWorldX * nextTransform.scale + nextTransform.x;
  const centeredScreenY = expectedWorldY * nextTransform.scale + nextTransform.y;

  assert.ok(Math.abs(centeredScreenX - 600) <= 2);
  assert.ok(Math.abs(centeredScreenY - 400) <= 2);
});
