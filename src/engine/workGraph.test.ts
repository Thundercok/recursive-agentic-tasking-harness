import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addWorkNodeInOverlay,
  buildWorkGraphWorkspace,
  buildWorkNodeHandoffPrompt,
  computeDagLayout,
  computeLineageSet,
  createEmptyWorkGraphOverlay,
  deriveCleanNodeTitle,
  deriveDistilledSummary,
  getWaitingNodesAcrossRepos,
  linkNodesInOverlay,
  NODE_HEIGHT,
  NODE_WIDTH,
  normalizeWorkGraphOverlay,
  RANK_STEP_X,
  wouldCreateCycle,
  type WorkNode,
} from './workGraph';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';
import { emptyCounts, type LineData } from './line';
import { createDefaultSnapshot } from './workspaceStore';
import {
  buildWorkspaceBundle,
  extractSnapshotFromBundle,
  parseImportedWorkspace,
  serializeWorkspaceForExport,
} from './workspaceSync';

function makeNode(id: string, parentIds: string[], order = 0, extra: Partial<WorkNode> = {}): WorkNode {
  return {
    id,
    repoId: 'rat',
    parentIds,
    title: `Node ${id}`,
    summary: `Distilled outcome for ${id}.`,
    status: 'proven',
    step: 'you',
    agent: 'claude',
    files: [{ path: `rat/${id}.py`, added: 12, removed: 3 }],
    updatedMinutesAgo: 5,
    createdOrder: order,
    ...extra,
  };
}

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  );
}

test('computeDagLayout produces non-overlapping 248x92 left-to-right coordinates for chains, 3-way forks, and 2-parent merges', () => {
  const nodes: WorkNode[] = [
    makeNode('root', [], 0),
    makeNode('fork1', ['root'], 1),
    makeNode('fork2', ['root'], 2),
    makeNode('fork3', ['root'], 3),
    makeNode('mergeA', ['fork1', 'fork2'], 4),
    makeNode('branchB', ['fork3'], 5),
    makeNode('leaf', ['mergeA', 'branchB'], 6),
  ];

  const layout = computeDagLayout(nodes);
  assert.equal(layout.nodes.length, 7);
  assert.equal(layout.edges.length, 8);

  const byId = new Map(layout.nodes.map((p) => [p.node.id, p]));
  assert.equal(byId.get('root')!.width, NODE_WIDTH);
  assert.equal(byId.get('root')!.height, NODE_HEIGHT);

  // Strict left-to-right rank progression by RANK_STEP_X (316px)
  assert.equal(byId.get('fork1')!.x - byId.get('root')!.x, RANK_STEP_X);
  assert.equal(byId.get('mergeA')!.x - byId.get('fork1')!.x, RANK_STEP_X);
  assert.equal(byId.get('leaf')!.x - byId.get('mergeA')!.x, RANK_STEP_X);

  // Zero overlapping bounding boxes across all pairs (including all sample repos)
  for (let i = 0; i < layout.nodes.length; i += 1) {
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      assert.equal(
        boxesOverlap(layout.nodes[i], layout.nodes[j]),
        false,
        `Overlap detected between ${layout.nodes[i].node.id} and ${layout.nodes[j].node.id}`
      );
    }
  }

  for (const repo of SAMPLE_WORK_GRAPH_REPOS) {
    const sampleLayout = computeDagLayout(repo.nodes);
    for (let i = 0; i < sampleLayout.nodes.length; i += 1) {
      for (let j = i + 1; j < sampleLayout.nodes.length; j += 1) {
        assert.equal(
          boxesOverlap(sampleLayout.nodes[i], sampleLayout.nodes[j]),
          false,
          `Overlap in sample repo ${repo.repoId} between ${sampleLayout.nodes[i].node.id} and ${sampleLayout.nodes[j].node.id}`
        );
      }
    }
  }
});

test('wouldCreateCycle and linkNodesInOverlay reject self-loops, duplicates, and cycles while allowing valid DAG edges', () => {
  const nodes: WorkNode[] = [
    makeNode('a', [], 0),
    makeNode('b', ['a'], 1),
    makeNode('c', ['b'], 2),
    makeNode('d', ['a'], 3),
  ];

  // Valid DAG edge d -> c (creates 2-parent merge on c)
  assert.equal(wouldCreateCycle(nodes, 'd', 'c'), false);
  const valid = linkNodesInOverlay(createEmptyWorkGraphOverlay(), nodes, 'd', 'c');
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.overlay.addedEdges, [{ fromId: 'd', toId: 'c' }]);

  // Cycle c -> a must be rejected
  assert.equal(wouldCreateCycle(nodes, 'c', 'a'), true);
  const cyclic = linkNodesInOverlay(createEmptyWorkGraphOverlay(), nodes, 'c', 'a');
  assert.equal(cyclic.ok, false);

  // Self-loop b -> b must be rejected
  const selfLoop = linkNodesInOverlay(createEmptyWorkGraphOverlay(), nodes, 'b', 'b');
  assert.equal(selfLoop.ok, false);

  // Duplicate a -> b must be rejected
  const dup = linkNodesInOverlay(createEmptyWorkGraphOverlay(), nodes, 'a', 'b');
  assert.equal(dup.ok, false);
});

test('multi-parent context synthesis excludes raw logs/pastes and derives clean 5-7 word titles from long pastes', () => {
  const longPaste = [
    '[pasted · 112 lines]',
    'ChatGPT:',
    'Sure! Here is a complete analysis of the worker timeout architecture.',
    ...Array.from({ length: 105 }, (_, i) => `Detail line ${i + 1} covering backoff curves.`),
    '',
    'DECISION: Separate timeout exit 124 jittered retries from OOM exit 137 stops in rat/retry.py.',
  ].join('\n');

  const title = deriveCleanNodeTitle(longPaste);
  assert.ok(!title.toLowerCase().includes('pasted'));
  assert.ok(title.split(/\s+/).length <= 7);
  assert.ok(title.length <= 54);

  const summary = deriveDistilledSummary(longPaste);
  assert.ok(summary.includes('exit 124'));
  assert.ok(!summary.includes('Detail line 50'));

  const secretTranscript = 'SECRET_RAW_TRANSCRIPT_SHOULD_NEVER_LEAK';
  const parentA = makeNode('a', [], 0, {
    title: 'Split exit-124 vs OOM-137',
    summary: 'Retry 124 once with jitter; bail out on 137.',
    rawInput: secretTranscript,
    rawLog: [{ id: 'm1', role: 'assistant', content: secretTranscript }],
  });
  const parentB = makeNode('b', [], 1, {
    title: 'Inject RetryPolicy clock',
    summary: 'Clock callback injected in rat/retry.py.',
    files: [{ path: 'rat/retry.py', added: 48, removed: 19 }],
  });

  const mergedPrompt = buildWorkNodeHandoffPrompt({
    repoId: 'rat',
    prompt: 'Wire merged retry policy into CLI runner',
    parents: [parentA, parentB],
  });

  assert.ok(mergedPrompt.includes('Merged branch context (rat, 2 parents)'));
  assert.ok(mergedPrompt.includes('Retry 124 once with jitter'));
  assert.ok(mergedPrompt.includes('rat/retry.py +48 −19'));
  assert.ok(mergedPrompt.includes('Wire merged retry policy into CLI runner'));
  assert.ok(!mergedPrompt.includes(secretTranscript));
});

test('lineage highlighting, waiting triage, live ingestion, and backup overlay round-trip all work cleanly', () => {
  const sampleWs = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: { available: false, projects: [] },
    liveAvailable: false,
  });

  const waiting = getWaitingNodesAcrossRepos(sampleWs);
  assert.ok(waiting.length >= 2);

  const ratRepo = sampleWs.repos.find((r) => r.repoId === 'rat')!;
  const layout = computeDagLayout(ratRepo.nodes);
  const lineage = computeLineageSet(ratRepo.nodes, layout.edges, ['rat-fix-retry']);
  assert.ok(lineage.nodeIds.has('rat-token-diet'));
  assert.ok(lineage.nodeIds.has('rat-exit-policy'));
  assert.ok(lineage.nodeIds.has('rat-extract-clock'));
  assert.ok(lineage.nodeIds.has('rat-queue-docs'));
  assert.ok(lineage.edgeIds.has('edge:rat-exit-policy->rat-fix-retry'));

  // Live ingestion maps jobs and links queued waits_for
  const liveLine: LineData = {
    available: true,
    projects: [
      {
        project: 'rat',
        counts: { ...emptyCounts(), turns: 4 },
        jobs: [
          {
            id: 'j1',
            project: 'rat',
            title: 'Fix retry loop',
            agent: 'claude',
            step: 'do',
            state: 'running',
            note: '12s',
            summary: 'Updating retry loop.',
            minutes: 1,
          },
          {
            id: 'j2',
            project: 'rat',
            title: 'Update retry docs',
            agent: 'agy',
            step: 'do',
            state: 'queued',
            note: 'waits for Fix retry loop',
            summary: 'Waiting on loop fix.',
            minutes: 2,
          },
        ],
      },
    ],
  };

  const liveWs = buildWorkGraphWorkspace({
    sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
    lineData: liveLine,
    liveAvailable: true,
  });
  assert.equal(liveWs.source, 'live');
  assert.deepEqual(liveWs.repos[0].nodes[1].parentIds, ['j1']);

  // Backup round-trip for the WorkGraphOverlay (version 3 since aa7703b)
  let overlay = createEmptyWorkGraphOverlay();
  overlay = addWorkNodeInOverlay(overlay, makeNode('custom-1', ['rat-fix-retry'], 10), { x: 960, y: 120 });
  const snap = { ...createDefaultSnapshot(), workGraphOverlay: overlay };
  const bundle = buildWorkspaceBundle(snap, [], ['documents']);
  const parsed = parseImportedWorkspace(serializeWorkspaceForExport(bundle));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const restored = extractSnapshotFromBundle(parsed.bundle);
    assert.equal(restored.workGraphOverlay?.version, 3);
    assert.equal(restored.workGraphOverlay?.addedNodes.length, 1);
    assert.deepEqual(restored.workGraphOverlay?.positions['custom-1'], { x: 960, y: 120 });
  }
  assert.equal(normalizeWorkGraphOverlay({ version: 1 }), null);
});
