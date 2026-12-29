import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultSnapshot, type WorkspaceSnapshot } from './workspaceStore';
import { createEmptyWorkGraphOverlay } from './workGraph';
import {
  buildWorkspaceBundle,
  compactWorkspaceForStorage,
  leaveOutBefore,
  parseImportedWorkspace,
  reconcileWorkspaceBundles,
  serializeWorkspaceForExport,
} from './workspaceSync';

function makeSnapshotWithAttachments(): WorkspaceSnapshot {
  const base = createDefaultSnapshot();
  return {
    ...base,
    conversations: [
      {
        ...base.conversations[0],
        title: 'Refactor auth middleware',
        messages: [
          {
            id: 'msg-1',
            role: 'user',
            content: 'Check this screenshot and refactor.',
            createdAt: '2026-12-07T10:00:00.000Z',
            streaming: true,
            attachments: [
              {
                id: 'att-1',
                name: 'trace.png',
                mimeType: 'image/png',
                kind: 'image',
                sizeBytes: 42000,
                base64Data: 'iVBORw0KGgoAAAANSUhEUg==',
                previewDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
              },
            ],
          },
        ],
      },
    ],
  };
}

test('compactWorkspaceForStorage clears streaming flags and strips binary image payloads', () => {
  const snapshot = makeSnapshotWithAttachments();
  const compact = compactWorkspaceForStorage(snapshot);

  assert.equal(compact.conversations[0].messages[0].streaming, false);
  const att = compact.conversations[0].messages[0].attachments?.[0];
  assert.ok(att);
  assert.equal(att.name, 'trace.png');
  assert.equal(att.base64Data, undefined);
  assert.equal(att.previewDataUrl, undefined);
});

test('reconcileWorkspaceBundles hydrates from server when server bundle is valid', () => {
  const browserBundle = buildWorkspaceBundle(createDefaultSnapshot(), [], ['documents', 'notes']);
  const serverSnapshot = makeSnapshotWithAttachments();
  const serverBundle = buildWorkspaceBundle(
    serverSnapshot,
    [
      {
        id: 'note-server',
        title: 'Release notes',
        content: 'Ship V1.0.0 workspace sync.',
        tags: ['release'],
        updatedAt: '2026-12-07',
      },
    ],
    ['documents', 'notes', 'translate']
  );

  const result = reconcileWorkspaceBundles(browserBundle, serverBundle);
  assert.equal(result.source, 'server');
  assert.equal(result.resolved.conversations[0].title, 'Refactor auth middleware');
  assert.equal(result.resolved.notes.length, 1);
  assert.equal(result.resolved.notes[0].id, 'note-server');
});

test('reconcileWorkspaceBundles migrates substantive browser data when server is empty', () => {
  const browserSnapshot = makeSnapshotWithAttachments();
  const browserBundle = buildWorkspaceBundle(browserSnapshot, [], ['documents']);

  const result = reconcileWorkspaceBundles(browserBundle, null);
  assert.equal(result.source, 'migrate-browser');
  assert.equal(result.resolved.conversations[0].messages.length, 1);
});

test('reconcileWorkspaceBundles keeps clean browser default when both server and browser are empty', () => {
  const emptyBundle = buildWorkspaceBundle(createDefaultSnapshot(), [], ['documents', 'notes', 'translate']);
  const result = reconcileWorkspaceBundles(emptyBundle, null);
  assert.equal(result.source, 'browser');
  assert.equal(result.resolved.conversations[0].messages.length, 0);
});

test('serializeWorkspaceForExport and parseImportedWorkspace round-trip and reject malformed input', () => {
  const bundle = buildWorkspaceBundle(
    makeSnapshotWithAttachments(),
    [
      {
        id: 'note-1',
        title: 'API audit',
        content: 'Verify contained paths.',
        tags: ['security'],
        updatedAt: '2026-12-07',
      },
    ],
    ['documents', 'translate']
  );

  const exported = serializeWorkspaceForExport(bundle);
  const parsed = parseImportedWorkspace(exported);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.bundle.conversations[0].title, 'Refactor auth middleware');
    assert.equal(parsed.bundle.notes.length, 1);
    assert.deepEqual(parsed.bundle.enabledToolIds, ['documents', 'translate']);
  }

  const invalidJson = parseImportedWorkspace('{ not valid json');
  assert.equal(invalidJson.ok, false);

  const missingFields = parseImportedWorkspace(JSON.stringify({ version: 1, notes: [] }));
  assert.equal(missingFields.ok, false);
});

test('saving a large workspace keeps every thread, message and note', () => {
  const snapshot = createDefaultSnapshot();
  const projectId = snapshot.activeProjectId;
  const conversations = Array.from({ length: 70 }, (_, i) => ({
    ...snapshot.conversations[0],
    id: `c${i}`,
    projectId,
    title: `thread ${i}`,
    messages: Array.from({ length: 100 }, (_, j) => ({
      id: `m${i}-${j}`,
      role: 'user' as const,
      content: `message ${j}`,
      createdAt: '2026-12-15T00:00:00.000Z',
    })),
  }));
  const notes = Array.from({ length: 320 }, (_, i) => ({
    id: `n${i}`,
    title: `note ${i}`,
    content: '',
    tags: [],
    updatedAt: '2026-12-15',
  }));
  const bundle = buildWorkspaceBundle({ ...snapshot, conversations }, notes, ['notes']);
  const roundTrip = reconcileWorkspaceBundles(bundle, JSON.parse(serializeWorkspaceForExport(bundle))).resolved;
  assert.equal(roundTrip.conversations.length, 70);
  assert.equal(roundTrip.conversations[0].messages.length, 100);
  assert.equal(roundTrip.conversations[0].messages[0].content, 'message 0');
  assert.equal(roundTrip.notes.length, 320);
});

test('reconcile keeps threads and notes edited after the server copy was saved', () => {
  const server = buildWorkspaceBundle(makeSnapshotWithAttachments(), [], ['documents'], '2026-12-10T10:00:00.000Z');
  const serverConv = server.conversations[0];
  const offlineEdit = {
    ...serverConv,
    updatedAt: '2026-12-10T11:00:00.000Z',
    messages: [
      ...serverConv.messages,
      { id: 'm-offline', role: 'user' as const, content: 'typed while the server was down', createdAt: '2026-12-10T11:00:00.000Z' },
    ],
  };
  const newThread = {
    ...serverConv,
    id: 'conv-offline',
    title: 'New offline thread',
    updatedAt: '2026-12-10T11:05:00.000Z',
    messages: [{ id: 'm2', role: 'user' as const, content: 'hello', createdAt: '2026-12-10T11:05:00.000Z' }],
  };
  const staleEmpty = { ...serverConv, id: 'conv-empty', messages: [], updatedAt: '2026-12-10T12:00:00.000Z' };
  const browser = {
    ...server,
    updatedAt: '2026-12-10T12:00:00.000Z',
    conversations: [newThread, offlineEdit, staleEmpty],
    notes: [{ id: 'n-off', title: 'offline', content: 'x', tags: [], updatedAt: '2026-12-10T11:10:00.000Z' }],
  };

  const result = reconcileWorkspaceBundles(browser as never, server);
  assert.equal(result.source, 'merge-browser');
  const ids = result.resolved.conversations.map((c) => c.id);
  assert.deepEqual(ids, ['conv-offline', serverConv.id]);
  assert.equal(result.resolved.conversations[1].messages.at(-1)?.id, 'm-offline');
  assert.deepEqual(result.resolved.notes.map((n) => n.id), ['n-off']);
});

test('reconcile takes the server copy when the browser has nothing newer', () => {
  const server = buildWorkspaceBundle(makeSnapshotWithAttachments(), [], ['documents'], '2026-12-10T10:00:00.000Z');
  const browser = { ...server, conversations: server.conversations.map((c) => ({ ...c, updatedAt: '2026-12-09T00:00:00.000Z' })) };
  assert.equal(reconcileWorkspaceBundles(browser, server).source, 'server');
});

test('merging a browser copy keeps the older server messages it no longer holds', () => {
  const snap = makeSnapshotWithAttachments();
  const many = [
    snap.conversations[0].messages[0],
    ...Array.from({ length: 59 }, (_, i) => ({
      id: `m${i + 2}`,
      role: 'user' as const,
      content: `message ${i + 2}`,
      createdAt: '2026-12-10T09:00:00.000Z',
    })),
  ];
  snap.conversations[0] = { ...snap.conversations[0], messages: many };
  const server = buildWorkspaceBundle(snap, [], ['documents'], '2026-12-10T10:00:00.000Z');
  const serverConv = server.conversations[0];
  // what saveWorkspaceSnapshot keeps: the last 40 messages
  const browserConv = {
    ...serverConv,
    updatedAt: '2026-12-10T11:00:00.000Z',
    messages: [
      ...many.slice(-40),
      { id: 'm-new', role: 'user' as const, content: 'offline', createdAt: '2026-12-10T11:00:00.000Z' },
    ],
  };
  const browser = { ...server, conversations: [browserConv] };
  const result = reconcileWorkspaceBundles(browser as never, server);
  assert.equal(result.source, 'merge-browser');
  const msgs = result.resolved.conversations[0].messages;
  assert.equal(msgs.length, 61);
  assert.equal(msgs.at(-1)?.id, 'm-new');
  assert.equal(msgs[0].id, 'msg-1');
});

test('after a fresh start, chats and notes from before it are left out and later ones stay', () => {
  const base = buildWorkspaceBundle(createDefaultSnapshot(), [], []);
  const chat = (id: string, updatedAt: string) => ({ ...base.conversations[0], id, title: id, createdAt: updatedAt, updatedAt });
  const note = (id: string, updatedAt: string) => ({ id, title: id, content: '', tags: [], createdAt: updatedAt, updatedAt });
  const bundle = {
    ...base,
    conversations: [chat('old', '2026-12-28T10:00:00Z'), chat('new', '2026-12-30T10:00:00Z')],
    activeConversationId: 'old',
    notes: [note('n-old', '2026-12-28T10:00:00Z'), note('n-new', '2026-12-30T10:00:00Z')],
    workGraphOverlay: { ...createEmptyWorkGraphOverlay(), updatedAt: '2026-12-28T10:00:00Z' },
  };
  const fresh = leaveOutBefore(bundle, Date.parse('2026-12-29T00:00:00Z'));
  assert.deepEqual(fresh.conversations.map((c) => c.id), ['new']);
  assert.equal(fresh.activeConversationId, 'new');
  assert.deepEqual(fresh.notes.map((n) => n.id), ['n-new']);
  assert.equal(fresh.workGraphOverlay, undefined);
  assert.equal(leaveOutBefore(bundle, 0), bundle);
});

test('a fresh start with nothing after it leaves one empty chat, never none', () => {
  const base = buildWorkspaceBundle(createDefaultSnapshot(), [], []);
  const old = { ...base, conversations: base.conversations.map((c) => ({ ...c, title: 'old', updatedAt: '2026-12-01T00:00:00Z' })) };
  const fresh = leaveOutBefore(old, Date.parse('2026-12-29T00:00:00Z'));
  assert.equal(fresh.conversations.length, 1);
  assert.equal(fresh.conversations[0].messages.length, 0);
  assert.equal(fresh.activeConversationId, fresh.conversations[0].id);
});
