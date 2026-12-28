import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildFallbackProjectMap } from './projectMap';
import {
  buildWorkGraphWorkspace,
  computeDagLayout,
  createEmptyWorkGraphOverlay,
} from './workGraph';
import {
  buildMergedBranchInOverlay,
  buildQuickJumpEntries,
  queueNodeBehindInOverlay,
  resolveCollisionPair,
  searchQuickJumpEntries,
} from './workGraphQuickJump';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

describe('collision resolver & Cmd+K quick jump engine', () => {
  it('resolves the cli.py collision pair and clears the shared_file arc when queued behind', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const initialLayout = computeDagLayout(ratRepo.nodes);
    const sharedEdge = initialLayout.edges.find((e) => e.kind === 'shared_file');
    assert.ok(sharedEdge, 'expected sample rat repo to have a shared_file collision edge');

    const pair = resolveCollisionPair(ratRepo.nodes, {
      fromId: sharedEdge.fromId,
      toId: sharedEdge.toId,
      filePath: sharedEdge.label || 'cli.py',
    });
    assert.ok(pair);
    assert.equal(pair.primaryFile, 'rat/cli.py');
    assert.ok(pair.sharedFiles.includes('rat/cli.py'));

    // Queue B behind A -> zero-token overlay mutation
    const baseOverlay = createEmptyWorkGraphOverlay();
    const nextOverlay = queueNodeBehindInOverlay(
      baseOverlay,
      ratRepo.nodes,
      pair.nodeA,
      pair.nodeB,
      pair.primaryFile
    );
    const updatedWorkspace = buildWorkGraphWorkspace({
      sampleRepos: SAMPLE_WORK_GRAPH_REPOS,
      lineData: { available: false, projects: [] },
      liveAvailable: false,
      overlay: nextOverlay,
    });
    const updatedRat = updatedWorkspace.repos.find((r) => r.repoId === 'rat')!;
    const updatedNodeB = updatedRat.nodes.find((n) => n.id === pair.nodeB.id)!;

    assert.equal(updatedNodeB.status, 'queued');
    assert.ok(updatedNodeB.parentIds.includes(pair.nodeA.id));

    // Confirm the concurrent shared_file amber arc is now resolved on the DAG layout
    const nextLayout = computeDagLayout(updatedRat.nodes);
    const remainingShared = nextLayout.edges.filter(
      (e) =>
        e.kind === 'shared_file' &&
        ((e.fromId === pair.nodeA.id && e.toId === pair.nodeB.id) ||
          (e.fromId === pair.nodeB.id && e.toId === pair.nodeA.id))
    );
    assert.equal(remainingShared.length, 0, 'queueing B behind A should resolve their shared_file collision');
  });

  it('spawns a merged child branch inheriting both colliding parents', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const sharedEdge = computeDagLayout(ratRepo.nodes).edges.find((e) => e.kind === 'shared_file')!;
    const pair = resolveCollisionPair(ratRepo.nodes, {
      fromId: sharedEdge.fromId,
      toId: sharedEdge.toId,
      filePath: sharedEdge.label || 'cli.py',
    })!;

    const baseOverlay = createEmptyWorkGraphOverlay();
    const { overlay, mergedNode } = buildMergedBranchInOverlay(
      baseOverlay,
      ratRepo.repoId,
      pair.nodeA,
      pair.nodeB,
      pair.sharedFiles,
      1700000000000
    );

    assert.deepEqual(mergedNode.parentIds, [pair.nodeA.id, pair.nodeB.id]);
    assert.equal(mergedNode.title, 'Merge cli.py changes');
    assert.ok(mergedNode.files.some((f) => f.path === 'rat/cli.py'));
    assert.equal(overlay.addedNodes.length, 1);
  });

  it('indexes and ranks repos, nodes, colliding files, and project map subsystems for Cmd+K', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const secondRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId !== 'rat')!;
    const layout = computeDagLayout(ratRepo.nodes);
    const projectMap = buildFallbackProjectMap(ratRepo);
    const entries = buildQuickJumpEntries({
      repos: SAMPLE_WORK_GRAPH_REPOS,
      activeRepoId: 'rat',
      projectMap,
      activeSharedEdges: layout.edges,
    });

    const cliHits = searchQuickJumpEntries(entries, 'cli.py', 'rat');
    assert.ok(cliHits.length > 0);
    const collidingFile = cliHits.find((h) => h.kind === 'file' && h.filePath === 'rat/cli.py');
    assert.ok(collidingFile, 'expected rat/cli.py in Cmd+K results');
    assert.ok(collidingFile.collision, 'expected rat/cli.py to carry collision metadata');

    const crossRepoHits = searchQuickJumpEntries(entries, secondRepo.repoId, 'rat');
    assert.ok(crossRepoHits.some((h) => h.kind === 'repo' && h.repoId === secondRepo.repoId));

    const subHits = searchQuickJumpEntries(entries, 'RAT Core', 'rat');
    assert.ok(subHits.some((h) => h.kind === 'subsystem' && h.subsystemId === 'rat'));
  });
});
