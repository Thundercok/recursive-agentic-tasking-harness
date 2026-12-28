import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildForkedTurnNode,
  clampSplitChatWidth,
  getAdjacentNodeLinks,
  SPLIT_CANVAS_MIN_WIDTH_PX,
  SPLIT_CHAT_MAX_WIDTH_PX,
  SPLIT_CHAT_MIN_WIDTH_PX,
} from './workGraphFocus';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

test('getAdjacentNodeLinks resolves direct parents and children in creation order without self-loops', () => {
  const ratNodes = SAMPLE_WORK_GRAPH_REPOS[0].nodes;

  const fixRetryLinks = getAdjacentNodeLinks(ratNodes, 'rat-fix-retry');
  assert.deepEqual(
    fixRetryLinks.parents.map((n) => n.id),
    ['rat-exit-policy', 'rat-extract-clock']
  );
  assert.deepEqual(
    fixRetryLinks.children.map((n) => n.id),
    ['rat-queue-docs']
  );

  const rootLinks = getAdjacentNodeLinks(ratNodes, 'rat-token-diet');
  assert.equal(rootLinks.parents.length, 0);
  assert.deepEqual(
    rootLinks.children.map((n) => n.id),
    ['rat-exit-policy', 'rat-extract-clock']
  );

  const missing = getAdjacentNodeLinks(ratNodes, 'does-not-exist');
  assert.deepEqual(missing, { parents: [], children: [] });
});

test('buildForkedTurnNode creates a clean 0-token child node linked to parent with seeded turn context', () => {
  const parent = SAMPLE_WORK_GRAPH_REPOS[0].nodes.find((n) => n.id === 'rat-fix-retry')!;
  const turn = parent.rawLog![1];

  const forked = buildForkedTurnNode({
    parentNode: parent,
    turn,
    newId: 'fork-test-1',
    createdOrder: 99,
  });

  assert.equal(forked.id, 'fork-test-1');
  assert.equal(forked.repoId, 'rat');
  assert.deepEqual(forked.parentIds, ['rat-fix-retry']);
  assert.ok(forked.title.length > 4 && forked.title.length <= 64);
  assert.ok(forked.summary.includes('SIGKILL') || forked.summary.includes('Attempt 1'));
  assert.equal(forked.rawLog?.length, 1);
  assert.equal(forked.rawLog?.[0].content, turn.content);
  assert.equal(forked.agent, 'claude');
  assert.equal(forked.status, 'done');
});

test('clampSplitChatWidth preserves minimum canvas and chat widths across screen sizes', () => {
  // Desktop 1244px main area (1440px minus left rail)
  assert.equal(clampSplitChatWidth(720, 1244), 720);
  assert.equal(clampSplitChatWidth(120, 1244), SPLIT_CHAT_MIN_WIDTH_PX);
  assert.equal(clampSplitChatWidth(1200, 1244), SPLIT_CHAT_MAX_WIDTH_PX);

  // Mid-size 900px main area -> chat cannot shrink canvas below SPLIT_CANVAS_MIN_WIDTH_PX
  assert.equal(clampSplitChatWidth(800, 900), 900 - SPLIT_CANVAS_MIN_WIDTH_PX);
});
