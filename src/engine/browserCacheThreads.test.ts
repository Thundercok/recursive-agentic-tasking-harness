import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultSnapshot,
  loadWorkspaceSnapshot,
  saveWorkspaceSnapshot,
  type WorkspaceConversation,
} from './workspaceStore.ts';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

test('the browser cache keeps the threads used most recently, not the first 40 in the list', () => {
  const base = createDefaultSnapshot('2026-01-01T00:00:00.000Z');
  const conversations: WorkspaceConversation[] = Array.from({ length: 45 }, (_, i) => ({
    id: `c${i}`,
    projectId: base.activeProjectId,
    title: `t${i}`,
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`,
    messages: [{ id: `m${i}`, role: 'user', content: `hi ${i}`, createdAt: '2026-01-01T00:00:00.000Z' }],
  }));
  // c44 is old in the list but was just edited (offline) and is the open thread.
  conversations[44] = { ...conversations[44], updatedAt: '2026-06-01T00:00:00.000Z', messages: [...conversations[44].messages, { id: 'new', role: 'user', content: 'edited offline', createdAt: '2026-06-01T00:00:00.000Z' }] };
  assert.equal(saveWorkspaceSnapshot({ ...base, conversations, activeConversationId: 'c44' }), true);
  const loaded = loadWorkspaceSnapshot();
  const c44 = loaded.conversations.find((c) => c.id === 'c44');
  assert.ok(c44, 'the open, most recently edited thread is kept');
  assert.equal(c44!.messages.at(-1)?.content, 'edited offline');
  assert.equal(loaded.activeConversationId, 'c44');
  assert.equal(loaded.conversations.length, 40);
  assert.ok(!loaded.conversations.some((c) => c.id === 'c0'), 'the least recently used thread is the one dropped');
});
