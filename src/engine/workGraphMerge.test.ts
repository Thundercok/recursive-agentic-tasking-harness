import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyWorkGraphOverlay, type WorkNode } from './workGraph';
import {
  buildConfirmedMergeInOverlay,
  computeCombinedDiffSummary,
  defaultMergedBranchTitle,
} from './workGraphMerge';

const diffA = [
  'diff --git a/rat/cli.py b/rat/cli.py',
  '--- a/rat/cli.py',
  '+++ b/rat/cli.py',
  '@@ -10,2 +10,4 @@',
  ' def main():',
  '+    enable_fast_mode()',
  '+    return 0',
].join('\n');

const diffB = [
  'diff --git a/rat/cli.py b/rat/cli.py',
  '--- a/rat/cli.py',
  '+++ b/rat/cli.py',
  '@@ -40,2 +40,3 @@',
  ' def status():',
  '-    print("old")',
  '+    print("new")',
  'diff --git a/rat/diet.py b/rat/diet.py',
  '--- a/rat/diet.py',
  '+++ b/rat/diet.py',
  '@@ -1,1 +1,2 @@',
  '+DIET_DEFAULT = True',
].join('\n');

const nodeA: WorkNode = {
  id: 'branch-a',
  repoId: 'rat',
  parentIds: ['root'],
  title: 'Fast CLI flags',
  summary: 'Add fast mode flag to CLI',
  status: 'needs_you',
  step: 'do',
  agent: 'claude',
  files: [{ path: 'rat/cli.py', added: 2, removed: 0 }],
  diff: diffA,
  updatedMinutesAgo: 4,
  createdOrder: 2,
};

const nodeB: WorkNode = {
  id: 'branch-b',
  repoId: 'rat',
  parentIds: ['root'],
  title: 'Diet status output',
  summary: 'Update status output & diet defaults',
  status: 'running',
  step: 'check',
  agent: 'agy-claude',
  files: [
    { path: 'rat/cli.py', added: 1, removed: 1 },
    { path: 'rat/diet.py', added: 1, removed: 0 },
  ],
  diff: diffB,
  updatedMinutesAgo: 2,
  createdOrder: 3,
};

test('computeCombinedDiffSummary highlights overlapping files first and totals deltas accurately', () => {
  const summary = computeCombinedDiffSummary(nodeA, nodeB);
  assert.equal(summary.totalFiles, 2);
  assert.deepEqual(summary.conflictingFiles, ['rat/cli.py']);
  assert.equal(summary.files[0].path, 'rat/cli.py');
  assert.equal(summary.files[0].conflict, true);
  assert.equal(summary.files[0].totalAdded, 3);
  assert.equal(summary.files[0].totalRemoved, 1);
  assert.equal(summary.totalAdded, 4);
  assert.equal(summary.totalRemoved, 1);
  assert.ok(summary.combinedDiffText.includes('enable_fast_mode()'));
  assert.ok(summary.combinedDiffText.includes('DIET_DEFAULT = True'));
  assert.equal(defaultMergedBranchTitle(summary), 'Merge cli.py changes');
});

test('buildConfirmedMergeInOverlay creates a 2-parent merged node with combined files and strategy note', () => {
  const summary = computeCombinedDiffSummary(nodeA, nodeB);
  const { overlay, mergedNode } = buildConfirmedMergeInOverlay({
    overlay: createEmptyWorkGraphOverlay(),
    repoId: 'rat',
    summary,
    title: 'Unified CLI + Diet branch',
    strategy: 'combine',
    note: 'Keep both fast flag and diet defaults',
    now: 5000,
  });

  assert.equal(overlay.addedNodes.length, 1);
  assert.deepEqual(mergedNode.parentIds, ['branch-a', 'branch-b']);
  assert.equal(mergedNode.title, 'Unified CLI + Diet branch');
  assert.equal(mergedNode.files.length, 2);
  assert.ok(mergedNode.summary.includes('Keep both fast flag'));
  assert.ok(mergedNode.diff?.includes('DIET_DEFAULT = True'));
});
