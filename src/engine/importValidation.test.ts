import test from 'node:test';
import assert from 'node:assert/strict';
import { parseImportedWorkspace } from './workspaceSync.ts';

const at = '2026-01-01T00:00:00.000Z';
const backup = (conversations: unknown[]) =>
  JSON.stringify({
    version: 1,
    updatedAt: at,
    projects: [{ id: 'p1', name: 'P', description: '', createdAt: at, updatedAt: at }],
    activeProjectId: 'p1',
    conversations,
    activeConversationId: 'c1',
    notes: [],
    enabledToolIds: ['notes'],
  });

test('a backup with a broken message entry imports without the entry instead of crashing the thread view', () => {
  const r = parseImportedWorkspace(
    backup([
      {
        id: 'c1',
        projectId: 'p1',
        title: 't',
        archived: false,
        createdAt: at,
        updatedAt: at,
        messages: [null, { id: 'm1', role: 'user' }, { id: 'm2', role: 'user', content: 'ok', createdAt: at }],
      },
    ])
  );
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.bundle.conversations[0].messages.map((m) => m.id), ['m2']);
});

test('a thread whose project is missing is moved into a project the sidebar shows', () => {
  const r = parseImportedWorkspace(
    backup([{ id: 'c1', projectId: 'gone', title: 't', archived: false, createdAt: at, updatedAt: at, messages: [] }])
  );
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.bundle.conversations[0].projectId, 'p1');
});
