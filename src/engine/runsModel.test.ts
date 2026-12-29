import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildUnifiedRuns,
  checkSendCommandGuard,
  deriveConversationIdFromRun,
  findOpenNeedsYouQuestion,
  formatDocumentTitle,
  formatRunSpend,
  formatStepCheckResult,
  formatStepsSummary,
  formatStatusWord,
  resolveAssistantMessageStatus,
  resolveConversationRunStatus,
  resolveSendTarget,
  shouldRenderTreeAsGraph,
} from './runsModel';
import { SAMPLE_GRAPHS } from './sampleGraphs';
import type { TreeData, TreeEvent } from './treeView';
import {
  createDefaultSnapshot,
  createProject,
  renameProject,
  type WorkspaceConversation,
} from './workspaceStore';
import { GraphNodeInspector } from '../components/GraphNodeInspector';
import { RunTextView } from '../components/RunTextView';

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

test('1. after page load, a message goes to the chat on screen even if workspace.activeConversationId differs', () => {
  const base = createDefaultSnapshot('2026-12-25T00:00:00Z');
  const p1 = base.activeProjectId;
  const chatA = makeConv({
    id: 'chat-a',
    projectId: p1,
    title: 'Chat A',
    updatedAt: '2026-12-25T01:00:00Z',
    messages: [
      { id: 'm1', role: 'user', content: 'old question', createdAt: '2026-12-25T01:00:00Z' },
      { id: 'm2', role: 'assistant', content: 'old answer', createdAt: '2026-12-25T01:00:01Z' },
    ],
  });
  const chatB = makeConv({
    id: 'chat-b',
    projectId: p1,
    title: 'Chat B',
    updatedAt: '2026-12-25T02:00:00Z',
    messages: [
      { id: 'm3', role: 'user', content: 'newer question', createdAt: '2026-12-25T02:00:00Z' },
      { id: 'm4', role: 'assistant', content: 'newer answer', createdAt: '2026-12-25T02:00:01Z' },
    ],
  });

  const workspace = {
    ...base,
    activeConversationId: 'chat-a',
    conversations: [chatA, chatB],
  };

  // On page load, buildUnifiedRuns places newer Chat B first and selects it on screen
  const runs = buildUnifiedRuns({
    realTrees: [],
    conversations: workspace.conversations,
    activeProjectId: p1,
    runningConversationId: null,
    sampleTree: null,
  });
  const selectedRunId = runs[0].id;
  assert.equal(selectedRunId, 'chat:chat-b');
  assert.equal(deriveConversationIdFromRun(selectedRunId), 'chat-b');

  // Sending routes explicitly to Chat B (on screen), never stale activeConversationId Chat A
  const target = resolveSendTarget({
    workspace,
    selectedRunId,
    activeProjectId: p1,
  });
  assert.equal(target.createdNew, false);
  assert.equal(target.conversationId, 'chat-b');
  assert.equal(target.runId, 'chat:chat-b');
  assert.equal(target.workspace.activeConversationId, 'chat-b');
});

test('2. sending from empty screen, a tree, the sample, or after a project switch creates a new chat', () => {
  const base = createDefaultSnapshot('2026-12-25T00:00:00Z');
  const p1 = base.activeProjectId;
  const withTwoProjects = createProject(base, 'Second Repo');
  const p2 = withTwoProjects.activeProjectId;
  const chatInP1 = makeConv({
    id: 'chat-p1',
    projectId: p1,
    title: 'Old repo chat',
    messages: [{ id: 'm1', role: 'user', content: 'hi', createdAt: '2026-12-25T00:00:00Z' }],
  });
  const workspace = {
    ...withTwoProjects,
    conversations: [...withTwoProjects.conversations, chatInP1],
  };

  // Empty screen
  const fromEmpty = resolveSendTarget({ workspace, selectedRunId: null, activeProjectId: p1 });
  assert.equal(fromEmpty.createdNew, true);
  assert.equal(
    fromEmpty.workspace.conversations.find((c) => c.id === fromEmpty.conversationId)?.projectId,
    p1
  );

  // Task tree
  const fromTree = resolveSendTarget({ workspace, selectedRunId: 'tree:t1', activeProjectId: p1 });
  assert.equal(fromTree.createdNew, true);
  assert.notEqual(fromTree.conversationId, 'chat-p1');

  // Sample run
  const fromSample = resolveSendTarget({
    workspace,
    selectedRunId: 'sample:sample-rat-orchestrator',
    activeProjectId: p1,
  });
  assert.equal(fromSample.createdNew, true);

  // Right after switching project (selectedRunId still pointing at chat from p1 while activeProjectId is p2)
  const afterSwitch = resolveSendTarget({
    workspace,
    selectedRunId: 'chat:chat-p1',
    activeProjectId: p2,
  });
  assert.equal(afterSwitch.createdNew, true);
  assert.equal(
    afterSwitch.workspace.conversations.find((c) => c.id === afterSwitch.conversationId)?.projectId,
    p2
  );
});

test('3. accepted prompts pass the send guard so input clears; refused commands fail the guard so input stays', () => {
  const accepted = checkSendCommandGuard({
    rawInput: 'Fix the failing auth test',
    attachments: [],
    enabledToolIds: [],
    raceMode: false,
    pinnedLane: 'auto',
    typoWarned: null,
  });
  assert.deepEqual(accepted, { kind: 'ok' });

  const typo = checkSendCommandGuard({
    rawInput: '/plann refactor router',
    attachments: [],
    enabledToolIds: [],
    raceMode: false,
    pinnedLane: 'auto',
    typoWarned: null,
  });
  assert.equal(typo.kind, 'refused');
  if (typo.kind === 'refused') {
    assert.match(typo.message, /\/plan/);
    assert.equal(typo.nextTypoWarned, '/plann refactor router');
  }

  for (const removed of ['/history', '/vitals', '/history 10', '/vitals now']) {
    const res = checkSendCommandGuard({
      rawInput: removed,
      attachments: [],
      enabledToolIds: [],
      raceMode: false,
      pinnedLane: 'auto',
      typoWarned: null,
    });
    assert.deepEqual(res, {
      kind: 'refused',
      message: 'Not available here. Use the RAT terminal.',
      nextTypoWarned: null,
    });
  }
});

test('4. with chat A running and chat B open, only chat A is labelled running', () => {
  const chatA = makeConv({
    id: 'chat-a',
    projectId: 'p1',
    title: 'Chat A',
    updatedAt: '2026-12-25T01:00:00Z',
    messages: [
      { id: 'm1', role: 'user', content: 'run tests', createdAt: '2026-12-25T01:00:00Z' },
    ],
  });
  const chatB = makeConv({
    id: 'chat-b',
    projectId: 'p1',
    title: 'Chat B',
    updatedAt: '2026-12-25T02:00:00Z',
    messages: [
      { id: 'm2', role: 'user', content: 'explain hook', createdAt: '2026-12-25T02:00:00Z' },
      { id: 'm3', role: 'assistant', content: 'It polls trees.', createdAt: '2026-12-25T02:00:01Z' },
    ],
  });

  const runs = buildUnifiedRuns({
    realTrees: [],
    conversations: [chatA, chatB],
    activeProjectId: 'p1',
    runningConversationId: 'chat-a',
    sampleTree: null,
  });

  const runA = runs.find((r) => r.conversationId === 'chat-a');
  const runB = runs.find((r) => r.conversationId === 'chat-b');
  assert.equal(runA?.status, 'running');
  assert.equal(runA?.statusLabel, 'running');
  assert.equal(runB?.status, 'done');
  assert.equal(runB?.statusLabel, 'done');
});

test('5. an open needs_you event returns its question; an answered one returns nothing', () => {
  const openEvents: TreeEvent[] = [
    { seq: 1, kind: 'started', node: 's1' },
    { seq: 2, kind: 'needs_you', node: 's3', detail: 'Use SIGTERM or SIGKILL?' },
  ];
  assert.deepEqual(findOpenNeedsYouQuestion(openEvents), {
    nodeId: 's3',
    question: 'Use SIGTERM or SIGKILL?',
    seq: 2,
  });
  assert.equal(findOpenNeedsYouQuestion(openEvents, 's3')?.question, 'Use SIGTERM or SIGKILL?');
  assert.equal(findOpenNeedsYouQuestion(openEvents, 's1'), null);

  const answeredEvents: TreeEvent[] = [
    ...openEvents,
    { seq: 3, kind: 'answered', node: 's3', detail: 'SIGTERM with 2s grace' },
  ];
  assert.equal(findOpenNeedsYouQuestion(answeredEvents), null);
  assert.equal(findOpenNeedsYouQuestion(answeredEvents, 's3'), null);

  // Sample run ships with an open needs_you question so it is visible offline too
  const sampleQuestion = findOpenNeedsYouQuestion(SAMPLE_GRAPHS[0].events);
  assert.ok(sampleQuestion && sampleQuestion.question.length > 0);
  assert.equal(sampleQuestion.nodeId, 's3');
});

test('6. a chat with a race and a follow-up keeps rendering text, shows the follow-up, and lets the winner decide status', () => {
  const raceConv = makeConv({
    id: 'race-conv',
    projectId: 'p1',
    title: 'Race auth fix',
    messages: [
      { id: 'u1', role: 'user', content: '/race fix auth timeout', createdAt: '2026-12-25T00:00:00Z' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Fixed timeout handling in auth.ts.',
        createdAt: '2026-12-25T00:00:05Z',
        coreRun: {
          ok: true,
          available: true,
          mode: 'race',
          candidates: [
            {
              task_id: 'task-1',
              agent: 'agy-claude',
              version: 'claude-sonnet-4-6',
              exit_code: 0,
              seconds: 4.2,
              tokens: 3200,
              verdict: 'verified',
              diff: 'diff --git a/auth.ts b/auth.ts\n-old\n+new',
              response: 'Fixed timeout handling in auth.ts.',
              unsupported_claims: [],
              is_winner: true,
            },
            {
              task_id: 'task-2',
              agent: 'ollama',
              version: 'qwen2.5:7b',
              exit_code: 1,
              seconds: 6.1,
              tokens: 2100,
              verdict: 'rejected',
              diff: '',
              response: 'Failed build',
              unsupported_claims: ['tests failed'],
              is_winner: false,
            },
          ],
          winner: {
            task_id: 'task-1',
            agent: 'agy-claude',
            version: 'claude-sonnet-4-6',
            exit_code: 0,
            seconds: 4.2,
            tokens: 3200,
            verdict: 'verified',
            diff: 'diff --git a/auth.ts b/auth.ts\n-old\n+new',
            response: 'Fixed timeout handling in auth.ts.',
            unsupported_claims: [],
            is_winner: true,
          },
        },
      },
      { id: 'u2', role: 'user', content: 'Now explain why the old timeout failed.', createdAt: '2026-12-25T00:01:00Z' },
      { id: 'a2', role: 'assistant', content: 'The socket kept retrying without aborting.', createdAt: '2026-12-25T00:01:03Z' },
    ],
  });

  // Winner decides race status (losing candidate does not make the run failed)
  assert.equal(resolveAssistantMessageStatus(raceConv.messages[1]), 'done');
  // Plain Q&A follow-up says "done", not "done, unverified"
  assert.equal(resolveAssistantMessageStatus(raceConv.messages[3]), 'done');
  assert.equal(resolveConversationRunStatus(raceConv, false), 'done');

  // Non-empty diff without a passing check still says "done, unverified"
  const unverifiedEditStatus = resolveAssistantMessageStatus({
    id: 'a-edit',
    role: 'assistant',
    content: 'Edited auth.ts.',
    createdAt: '2026-12-25T00:02:00Z',
    coreRun: {
      ok: true,
      available: true,
      mode: 'single',
      winner: {
        task_id: 'task-3',
        agent: 'claude',
        version: 'sonnet',
        exit_code: 0,
        seconds: 2,
        tokens: 1000,
        verdict: 'low',
        diff: 'diff --git a/auth.ts b/auth.ts\n+change',
        response: 'Edited auth.ts.',
        unsupported_claims: [],
        is_winner: true,
      },
    },
  });
  assert.equal(unverifiedEditStatus, 'unverified');
  assert.equal(formatStatusWord(unverifiedEditStatus), 'done, unverified');

  // Rendering the chat shows both the inline race summary AND the follow-up reply
  const html = renderToStaticMarkup(createElement(RunTextView, { conversation: raceConv }));
  assert.match(html, /data-testid="race-results"/);
  assert.match(html, /agy-claude/);
  assert.match(html, /ollama/);
  assert.match(html, /won/);
  assert.match(html, /The socket kept retrying without aborting\./);
});

test('buildUnifiedRuns sorts needs you, failed, running, done and preserves server tree status', () => {
  const runs = buildUnifiedRuns({
    activeProjectId: 'p1',
    runningConversationId: null,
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
    runs.map((r) => [r.treeId, r.status, r.statusLabel]),
    [
      ['ask1', 'needs_you', 'needs you'],
      ['fail1', 'failed', 'failed'],
      ['run1', 'running', 'running'],
      ['done1', 'done', 'done'],
    ]
  );
});

test('step check results, spend, step count, and graph threshold rules hold', () => {
  assert.equal(formatStepCheckResult({ id: 's1', goal: 'Edit', status: 'done' }), 'done, unverified');
  assert.equal(
    formatStepCheckResult({ id: 's1', goal: 'Edit', status: 'done', check: 'pytest' }),
    'check passed'
  );
  assert.equal(formatRunSpend({ spentUsd: 0, spentTokens: 0 }), '');
  assert.equal(formatRunSpend({ spentUsd: 0.42, spentTokens: 90000, allQuota: true }), '90k tokens');
  assert.equal(formatRunSpend({ spentUsd: 0.42, spentTokens: 90000, allQuota: false }), '$0.42');
  assert.equal(formatStepsSummary(0, 0), '');
  assert.equal(formatStepsSummary(1, 1), '');
  assert.equal(formatStepsSummary(2, 4), '2/4 steps');
  assert.equal(shouldRenderTreeAsGraph(makeTree({ nodes: [{ id: 's1', goal: 'One', status: 'done' }] })), false);
  assert.equal(shouldRenderTreeAsGraph(makeTree()), true);
});

test('formatDocumentTitle reflects live needs_you, running, and unseen outcomes while ignoring samples', () => {
  const sampleNeedsYou = buildUnifiedRuns({
    activeProjectId: 'p1',
    runningConversationId: null,
    sampleTree: SAMPLE_GRAPHS[0].tree,
    realTrees: [],
    conversations: [],
  });
  assert.equal(formatDocumentTitle({ runs: sampleNeedsYou, unseenOutcome: null }), 'RAT');

  const liveNeedsYou = buildUnifiedRuns({
    activeProjectId: 'p1',
    runningConversationId: null,
    sampleTree: null,
    realTrees: [
      { id: 'ask1', goal: 'Need input 1', status: 'needs_you', spent_usd: 0, spent_tokens: 0, leaves: 2, done: 1, updated: 10 },
    ],
    conversations: [],
  });
  assert.equal(formatDocumentTitle({ runs: liveNeedsYou, unseenOutcome: null }), 'Needs you · RAT');

  const twoNeedsYou = buildUnifiedRuns({
    activeProjectId: 'p1',
    runningConversationId: null,
    sampleTree: null,
    realTrees: [
      { id: 'ask1', goal: 'Need input 1', status: 'needs_you', spent_usd: 0, spent_tokens: 0, leaves: 2, done: 1, updated: 10 },
      { id: 'ask2', goal: 'Need input 2', status: 'needs_you', spent_usd: 0, spent_tokens: 0, leaves: 2, done: 1, updated: 9 },
    ],
    conversations: [],
  });
  assert.equal(formatDocumentTitle({ runs: twoNeedsYou, unseenOutcome: null }), 'Needs you (2) · RAT');

  const liveRunning = buildUnifiedRuns({
    activeProjectId: 'p1',
    runningConversationId: null,
    sampleTree: null,
    realTrees: [
      { id: 'run1', goal: 'Working', status: 'running', spent_usd: 0, spent_tokens: 0, leaves: 2, done: 0, updated: 10 },
    ],
    conversations: [],
  });
  assert.equal(formatDocumentTitle({ runs: liveRunning, unseenOutcome: null }), 'Running · RAT');

  assert.equal(formatDocumentTitle({ runs: [], unseenOutcome: 'done' }), 'Done · RAT');
  assert.equal(formatDocumentTitle({ runs: [], unseenOutcome: 'failed' }), 'Failed · RAT');
  assert.equal(formatDocumentTitle({ runs: [], unseenOutcome: null }), 'RAT');
});

test('renameProject updates the matching project name and ignores blank names', () => {
  const base = createDefaultSnapshot();
  const created = createProject(base, 'Backend');
  const targetId = created.activeProjectId;

  const renamed = renameProject(created, targetId, '  API Gateway  ');
  assert.equal(renamed.projects.find((p) => p.id === targetId)?.name, 'API Gateway');
  assert.equal(renamed.projects.length, created.projects.length);

  const ignored = renameProject(renamed, targetId, '   ');
  assert.equal(ignored.projects.find((p) => p.id === targetId)?.name, 'API Gateway');
});

test('GraphNodeInspector renders an inline reply form when a step has an open needs_you question', () => {
  const sampleTree = SAMPLE_GRAPHS[0].tree;
  const node = sampleTree.nodes.find((n) => n.id === 's3')!;
  const html = renderToStaticMarkup(
    createElement(GraphNodeInspector, {
      tree: sampleTree,
      node,
      openQuestion: 'Use SIGTERM or SIGKILL?',
      onAnswerQuestion: async () => ({ ok: true }),
      onClose: () => {},
    })
  );
  assert.match(html, /data-testid="inspector-needs-you-question"/);
  assert.match(html, /Use SIGTERM or SIGKILL\?/);
  assert.match(html, /data-testid="inspector-needs-you-reply-input"/);
  assert.match(html, /data-testid="inspector-needs-you-reply-submit"/);
});

