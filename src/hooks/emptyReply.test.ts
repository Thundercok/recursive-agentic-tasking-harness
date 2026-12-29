import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChatStreamPayload, emptyReplyError } from './turnExecutionHelpers.ts';
import type { ConversationMessage } from '../engine/workspaceStore.ts';

const at = '2026-01-01T00:00:00.000Z';

test('an empty streamed reply is an error, not a finished "(no output)" answer', () => {
  assert.match(emptyReplyError('', undefined) ?? '', /empty reply/);
  assert.equal(emptyReplyError('text', undefined), null);
  assert.equal(emptyReplyError('', 'quota exceeded'), null);
});

test('an old "(no output)" placeholder is not replayed to the model as something it said', () => {
  const prev: ConversationMessage[] = [
    { id: '1', role: 'user', content: 'hi', createdAt: at },
    { id: '2', role: 'assistant', content: '(no output)', createdAt: at },
  ];
  const { messages } = buildChatStreamPayload({ previousMessages: prev, rawInput: 'again', attachments: [] });
  assert.deepEqual(messages.map((m) => m.content), ['hi', 'again']);
});
