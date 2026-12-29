import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChatStreamPayload, describeStreamFailure, markReplyStopped } from './turnExecutionHelpers.ts';
import type { ConversationMessage } from '../engine/workspaceStore.ts';

test('a network failure reads as an unreachable server, not a raw "Failed to fetch"', () => {
  assert.match(describeStreamFailure(new TypeError('Failed to fetch')).message, /server/i);
  assert.match(describeStreamFailure(new TypeError('NetworkError when attempting to fetch resource.')).message, /server/i);
  const stopped = describeStreamFailure(new DOMException('The user aborted a request.', 'AbortError'));
  assert.equal(stopped.aborted, true);
  assert.equal(describeStreamFailure(new Error('quota exceeded')).message, 'quota exceeded');
});

test('a reply stopped mid-stream is marked stopped, not left looking finished or "streaming"', () => {
  const msg: ConversationMessage = {
    id: 'm1',
    role: 'assistant',
    content: 'partial answer',
    createdAt: '2026-01-01T00:00:00Z',
    streaming: true,
    execution: {
      stage: 'executing',
      routeKind: 'chat',
      agent: 'gemini',
      escalated: false,
      processStatus: 'running',
      verification: { status: 'unverified', label: 'streaming' },
      steps: [{ id: 'stream', label: 'Streaming response', status: 'running' }],
    },
  };
  const out = markReplyStopped(msg);
  assert.equal(out.streaming, false);
  assert.equal(out.content, 'partial answer');
  assert.equal(out.execution?.verification.label, 'stopped');
  assert.equal(out.execution?.processStatus, 'n/a');
  assert.ok(out.execution?.steps.every((s) => s.status !== 'running'));
});

test('failed replies are not sent back to the model as if the assistant had said them', () => {
  const prev: ConversationMessage[] = [
    { id: 'u1', role: 'user', content: 'hi', createdAt: '' },
    { id: 'a1', role: 'assistant', content: 'Stream request failed (502)', error: 'Stream request failed (502)', createdAt: '' },
    { id: 'a2', role: 'assistant', content: '', createdAt: '' },
    { id: 'a3', role: 'assistant', content: 'hello', createdAt: '' },
  ];
  const { messages } = buildChatStreamPayload({ previousMessages: prev, rawInput: 'again', attachments: [] });
  assert.deepEqual(messages.map((m) => m.content), ['hi', 'hello', 'again']);
});
