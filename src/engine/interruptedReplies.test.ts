import test from 'node:test';
import assert from 'node:assert/strict';
import { repairInterruptedReplies, type WorkspaceConversation } from './workspaceStore.ts';
import { normalizeWorkspaceBundle } from './workspaceSync.ts';

const conv = (): WorkspaceConversation => ({
  id: 'c1',
  projectId: 'p1',
  title: 't',
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  messages: [
    { id: 'u', role: 'user', content: 'q', createdAt: '' },
    {
      id: 'a',
      role: 'assistant',
      content: '',
      createdAt: '',
      streaming: false,
      execution: {
        stage: 'executing',
        routeKind: 'chat',
        agent: 'gemini',
        escalated: false,
        processStatus: 'running',
        verification: { status: 'unverified', label: 'streaming' },
        steps: [{ id: 'stream', label: 'Streaming response', status: 'running' }],
      },
    },
  ],
});

test('a reply saved mid-stream (page reloaded) loads as interrupted, not as an empty finished card', () => {
  const [fixed] = repairInterruptedReplies([conv()]);
  const reply = fixed.messages[1];
  assert.equal(reply.execution?.stage, 'failed');
  assert.match(reply.error ?? '', /interrupted/i);
  assert.ok(reply.content.length > 0);
});

test('the server copy is repaired the same way when it is loaded', () => {
  const bundle = normalizeWorkspaceBundle({
    projects: [{ id: 'p1', name: 'x' }],
    conversations: [conv()],
    notes: [],
  });
  assert.equal(bundle?.conversations[0].messages[1].execution?.stage, 'failed');
});
