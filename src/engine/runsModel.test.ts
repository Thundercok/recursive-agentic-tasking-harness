import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUnifiedRuns,
  formatRunSpend,
  formatStepCheckResult,
  formatStepsSummary,
  formatStatusWord,
  resolveConversationRunStatus,
  resolveTreeRunStatus,
  shouldRenderTreeAsGraph,
} from './runsModel';
import type { TreeData } from './treeView';
import type { WorkspaceConversation } from './workspaceStore';

function makeTree(overrides: Partial<TreeData> = {}): TreeData {
  return {
    id: 't1',
    goal: 'Test goal',
    status: 'done',
    root: { id: 'root', goal: 'Test goal', status: 'done' },
    nodes: [
      { id: 's1', goal: 'Step 1', status: 'done', check: 'pytest -q' },
      { id: 's2', goal: 'Step 2', status: 'done', check: 'pytest -q' },
    ],
    budget: { max_usd: 2, max_tokens: 1_000_000, spent_usd: 0, spent_tokens: 0, calls: 2 },
    ...overrides,
  };
}

function makeConv(overrides: Partial<WorkspaceConversation> = {}): WorkspaceConversation {
  return {
    id: 'c1',
    projectId: 'p1',
    title: 'Fix test',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    archived: false,
    messages: [],
    ...overrides,
  };
}

test('buildUnifiedRuns sorts needs you, failed, running, done and omits empty conversations', () => {
  const runs = buildUnifiedRuns({
    activeProjectId: 'p1',
    activeConversationId: 'c-empty',
    hasActiveTask: false,
    sampleTree: null,
    realTrees: [
      { id: 'done1', goal: 'Done run', status: 'done', spent_usd: 0, spent_tokens: 12000, leaves: 2, done: 2, updated: 100 },
      { id: 'run1', goal: 'Running run', status: 'running', spent_usd: 0, spent_tokens: 5000, leaves: 2, done: 1, updated: 90 },
      { id: 'fail1', goal: 'Failed run', status: 'failed', spent_usd: 0.25, spent_tokens: 8000, leaves: 2, done: 1, updated: 80 },
      { id: 'ask1', goal: 'Needs you run', status: 'needs_you', spent_usd: 0, spent_tokens: 3000, leaves: 2, done: 0, updated: 70 },
    ],
    conversations: [makeConv({ id: 'c-empty', title: 'New session', messages: [] })],
  });

  assert.deepEqual(
    runs.map((r) => [r.treeId, r.statusLabel]),
    [
      ['ask1', 'needs you'],
      ['fail1', 'failed'],
      ['run1', 'running'],
      ['done1', 'done'],
    ]
  );
});

test('finished without a check resolves to done, unverified for trees, steps, and chats', () => {
  const unverifiedTree = makeTree({
    status: 'done',
    root_check: undefined,
    nodes: [{ id: 's1', goal: 'No check step', status: 'done' }],
  });
  assert.equal(resolveTreeRunStatus(unverifiedTree), 'unverified');
  assert.equal(formatStatusWord(resolveTreeRunStatus(unverifiedTree)), 'done, unverified');
  assert.equal(formatStepCheckResult({ id: 's1', goal: 'Edit', status: 'done' }), 'done, unverified');
  assert.equal(
    formatStepCheckResult({ id: 's1', goal: 'Edit', status: 'done', check: 'pytest' }),
    'check passed'
  );

  const chatUnverified = makeConv({
    messages: [
      { id: 'm1', role: 'user', content: 'hi', createdAt: '2026-12-25T00:00:00Z' },
      { id: 'm2', role: 'assistant', content: 'done', createdAt: '2026-12-25T00:00:01Z' },
    ],
  });
  assert.equal(resolveConversationRunStatus(chatUnverified, false), 'unverified');
  assert.equal(formatStatusWord(resolveConversationRunStatus(chatUnverified, false)), 'done, unverified');
});

test('spend and step count never show $0.00 or 0/0', () => {
  assert.equal(formatRunSpend({ spentUsd: 0, spentTokens: 0 }), '');
  assert.equal(formatRunSpend({ spentUsd: 0.42, spentTokens: 90000, allQuota: true }), '90k tokens');
  assert.equal(formatRunSpend({ spentUsd: 0.42, spentTokens: 90000, allQuota: false }), '$0.42');
  assert.equal(formatStepsSummary(0, 0), '');
  assert.equal(formatStepsSummary(1, 1), '');
  assert.equal(formatStepsSummary(2, 4), '2/4 steps');
});

test('graph only renders when a tree has 2 or more steps', () => {
  assert.equal(shouldRenderTreeAsGraph(makeTree({ nodes: [{ id: 's1', goal: 'One', status: 'done' }] })), false);
  assert.equal(shouldRenderTreeAsGraph(makeTree()), true);
});
