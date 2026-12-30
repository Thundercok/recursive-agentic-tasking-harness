import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildProjectsOrLooseNode,
  moveNodeToRepoInOverlay,
  requiresMultiRepoConfirmation,
} from './looseChatReassign';
import { createEmptyWorkGraphOverlay, type WorkNode } from './workGraph';

test('requiresMultiRepoConfirmation enforces read-only default and explicit multi-repo edit guard', () => {
  assert.deepEqual(
    requiresMultiRepoConfirmation('projects', 'readonly', 'Summarize status across all repos'),
    { required: false, reason: null }
  );
  assert.deepEqual(
    requiresMultiRepoConfirmation('projects', 'readonly', 'Sync shared eslint rules across repos'),
    { required: true, reason: 'mutating-intent' }
  );
  assert.deepEqual(
    requiresMultiRepoConfirmation('projects', 'edit', 'Check git branch names'),
    { required: true, reason: 'explicit-edit' }
  );
  assert.deepEqual(
    requiresMultiRepoConfirmation('loose', 'edit', 'Sync my weekend grocery list'),
    { required: false, reason: null }
  );
});

test('moveNodeToRepoInOverlay moves both base and overlay loose chats cleanly without losing logs', () => {
  const baseLoose: WorkNode = {
    id: 'inbox-idea-1',
    repoId: '_inbox',
    title: 'Draft retry spec',
    parentIds: [],
    status: 'done',
    step: 'do',
    loopPath: ['do'],
    agent: 'claude',
    updatedMinutesAgo: 12,
    createdOrder: 1,
    summary: 'Exploring backoff jitter',
    files: [{ path: 'spec.md', added: 24, removed: 0 }],
    rawLog: [{ id: 't-1', role: 'user', content: 'Let us sketch retry jitter' }],
  };

  const res1 = moveNodeToRepoInOverlay(createEmptyWorkGraphOverlay(), baseLoose, 'rat');
  assert.equal(res1.movedNode.repoId, 'rat');
  assert.equal(res1.movedNode.rawLog?.length, 1);
  assert.equal(res1.movedNode.files.length, 1);
  assert.ok(res1.overlay.removedNodeIds?.includes('inbox-idea-1'));
  assert.equal(res1.overlay.addedNodes.length, 1);

  // Moving an already-added overlay node back to loose (_inbox) updates in place
  const res2 = moveNodeToRepoInOverlay(res1.overlay, res1.movedNode, '_inbox');
  assert.equal(res2.movedNode.repoId, '_inbox');
  assert.equal(res2.movedNode.id, res1.movedNode.id);
  assert.equal(res2.overlay.addedNodes.length, 1);
});

test('buildProjectsOrLooseNode creates valid portfolio meta-chat and loose unplaced nodes', () => {
  const meta = buildProjectsOrLooseNode({
    id: 'meta-1',
    scope: 'projects',
    accessMode: 'readonly',
    prompt: 'Audit waiting chats across all repos',
    agent: 'claude',
    repoLabels: ['rat', 'ecp'],
  });
  assert.equal(meta.repoId, 'Github');
  assert.match(meta.summary, /read-only scan/i);

  const loose = buildProjectsOrLooseNode({
    id: 'loose-1',
    scope: 'loose',
    accessMode: 'readonly',
    prompt: 'Brainstorm pricing tiers before picking a repo',
    agent: 'codex',
  });
  assert.equal(loose.repoId, '_inbox');
  assert.match(loose.summary, /Unplaced/i);
});
