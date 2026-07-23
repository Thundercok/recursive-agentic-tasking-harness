import test from 'node:test';
import assert from 'node:assert/strict';
import { buildThreadExecutionGraph } from './threadGraph';
import type { WorkspaceConversation } from './workspaceStore';

test('buildThreadExecutionGraph converts single turns and parallel races into a layered DAG', () => {
  const conv: WorkspaceConversation = {
    id: 'conv-abc123',
    projectId: 'proj-1',
    title: 'Fix auth middleware',
    createdAt: '2026-12-24T10:00:00.000Z',
    updatedAt: '2026-12-24T10:05:00.000Z',
    archived: false,
    messages: [
      { id: 'm1', role: 'user', content: 'Check auth token expiry', createdAt: '2026-12-24T10:01:00.000Z' },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Updated expiry check in middleware.ts',
        createdAt: '2026-12-24T10:02:00.000Z',
        execution: {
          agent: 'claude',
          escalated: false,
          routeKind: 'core-single',
          stage: 'completed',
          processStatus: 'ok',
          verification: { status: 'verified', label: 'check passed' },
          steps: [],
          seconds: 9.4,
          tokens: 14200,
        },
      },
      { id: 'm3', role: 'user', content: '/race optimize cache lock', createdAt: '2026-12-24T10:03:00.000Z' },
      {
        id: 'm4',
        role: 'assistant',
        content: 'Winner: agy-claude',
        createdAt: '2026-12-24T10:04:00.000Z',
        coreRun: {
          ok: true,
          available: true,
          mode: 'race',
          winner: {
            task_id: 'race-1',
            agent: 'agy-claude',
            version: 'sonnet-4.5',
            verdict: 'verified',
            exit_code: 0,
            seconds: 12.2,
            tokens: 19000,
            response: 'Implemented lock-free read path',
            diff: 'diff --git a/cache.ts b/cache.ts\n+const x = 1;\n',
            unsupported_claims: [],
            is_winner: true,
          },
          candidates: [
            {
              task_id: 'race-1',
              agent: 'agy-claude',
              version: 'sonnet-4.5',
              verdict: 'verified',
              exit_code: 0,
              seconds: 12.2,
              tokens: 19000,
              response: 'Implemented lock-free read path',
              diff: 'diff --git a/cache.ts b/cache.ts\n+const x = 1;\n',
              unsupported_claims: [],
              is_winner: true,
            },
            {
              task_id: 'race-2',
              agent: 'ollama',
              version: 'qwen2.5-coder',
              verdict: 'rejected',
              exit_code: 1,
              seconds: 6.1,
              tokens: 8400,
              response: 'Failed test',
              diff: '',
              unsupported_claims: ['claimed tests passed'],
              is_winner: false,
            },
          ],
        },
      },
    ],
  };

  const { tree, events } = buildThreadExecutionGraph(conv, 'RAT Core', null);
  assert.equal(tree.status, 'failed'); // one candidate was rejected
  assert.ok(tree.nodes.some((n) => n.id === 't1' && n.status === 'done'));
  assert.ok(tree.nodes.some((n) => n.id === 't2-race' && n.group === true));
  assert.ok(tree.nodes.some((n) => n.id === 't2-agy-claude' && n.parent === 't2-race'));
  assert.ok(tree.nodes.some((n) => n.id === 't2-ollama' && n.status === 'failed'));
  assert.ok(tree.nodes.some((n) => n.id === 't2-verify' && n.depends_on?.length === 2));
  assert.equal(tree.budget.spent_tokens, 14200 + 19000 + 8400);
  assert.ok(events.length >= 4);
});
