import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adoptMergedWorkspace,
  mergeById,
  mergeRecord,
  mergeSet,
  mergeWorkGraphOverlay,
  mergeWorkspaceBundles,
} from './workspaceMerge';
import { buildWorkspaceBundle, type PersistedWorkspaceBundle } from './workspaceSync';
import type { WorkGraphOverlay } from './workGraph';

type Conv = PersistedWorkspaceBundle['conversations'][number];
type Note = PersistedWorkspaceBundle['notes'][number];

const msg = (id: string, createdAt = '2026-12-31T00:00:00.000Z') => ({ id, role: 'user' as const, content: id, createdAt });
const conv = (id: string, over: Partial<Conv> = {}): Conv => ({
  id,
  projectId: 'p',
  title: id,
  archived: false,
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
  messages: [],
  ...over,
});
const note = (id: string, content = id): Note =>
  ({ id, title: id, content, tags: [], createdAt: '2026-12-30T00:00:00.000Z', updatedAt: '2026-12-30T00:00:00.000Z' }) as Note;
const bundle = (over: Partial<PersistedWorkspaceBundle> = {}): PersistedWorkspaceBundle => ({
  version: 1,
  updatedAt: '2026-12-30T00:00:00.000Z',
  projects: [{ id: 'p', name: 'P', description: '', createdAt: 'x', updatedAt: 'x' }],
  activeProjectId: 'p',
  conversations: [conv('c1')],
  activeConversationId: 'c1',
  notes: [],
  enabledToolIds: ['documents'],
  ...over,
});

test('two tabs that each add a thread and a note keep both', () => {
  const base = bundle();
  const local = bundle({ conversations: [conv('mine'), conv('c1')], notes: [note('n-mine')], activeConversationId: 'mine' });
  const remote = bundle({ conversations: [conv('theirs'), conv('c1')], notes: [note('n-theirs')] });
  const merged = mergeWorkspaceBundles(base, local, remote);
  assert.deepEqual(merged.conversations.map((c) => c.id).sort(), ['c1', 'mine', 'theirs']);
  assert.deepEqual(merged.notes.map((n) => n.id).sort(), ['n-mine', 'n-theirs']);
  assert.equal(merged.activeConversationId, 'mine', 'the tab keeps its own open thread');
  // new threads stay at the top, the shared one below them
  assert.equal(merged.conversations[2].id, 'c1');
});

test('an item changed on one side takes that side; changed on both takes the local one', () => {
  const base = bundle({ notes: [note('a'), note('b')] });
  const local = bundle({ notes: [note('a', 'local edit'), note('b', 'local b')] });
  const remote = bundle({ notes: [note('a'), note('b', 'remote b')] });
  const merged = mergeWorkspaceBundles(base, local, remote);
  assert.equal(merged.notes.find((n) => n.id === 'a')?.content, 'local edit');
  assert.equal(merged.notes.find((n) => n.id === 'b')?.content, 'local b');
  const onlyRemote = mergeWorkspaceBundles(base, base, remote);
  assert.equal(onlyRemote.notes.find((n) => n.id === 'b')?.content, 'remote b');
});

test('an item deleted on one side and unchanged on the other is deleted; one changed on the other side stays', () => {
  const base = bundle({ notes: [note('gone'), note('kept')] });
  const local = bundle({ notes: [note('kept')] }); // deleted "gone" here
  const remote = bundle({ notes: [note('gone'), note('kept', 'edited there')] });
  const merged = mergeWorkspaceBundles(base, local, remote);
  assert.deepEqual(merged.notes.map((n) => [n.id, n.content]), [['kept', 'edited there']]);

  const remoteDeleted = bundle({ notes: [note('kept')] });
  const localEdited = bundle({ notes: [note('gone', 'edited here'), note('kept')] });
  assert.deepEqual(
    mergeWorkspaceBundles(base, localEdited, remoteDeleted).notes.map((n) => n.id),
    ['gone', 'kept'],
    'a deletion does not win over an edit'
  );
  assert.deepEqual(mergeWorkspaceBundles(base, base, remoteDeleted).notes.map((n) => n.id), ['kept']);
});

test('a thread both tabs wrote to keeps every message from both', () => {
  const base = bundle({ conversations: [conv('c1', { messages: [msg('m1')] })] });
  const local = bundle({ conversations: [conv('c1', { messages: [msg('m1'), msg('m-local', '2026-12-31T01:00:00.000Z')], updatedAt: '2026-12-31T01:00:00.000Z' })] });
  const remote = bundle({
    conversations: [conv('c1', { title: 'renamed there', messages: [msg('m1'), msg('m-remote', '2026-12-31T00:30:00.000Z')], updatedAt: '2026-12-31T02:00:00.000Z' })],
  });
  const c = mergeWorkspaceBundles(base, local, remote).conversations[0];
  assert.deepEqual(c.messages.map((m) => m.id), ['m1', 'm-remote', 'm-local'], 'in the order they were written');
  assert.equal(c.title, 'renamed there', 'a field only the remote side changed is taken');
  assert.equal(c.updatedAt, '2026-12-31T02:00:00.000Z');
});

test('with no synced copy nothing counts as deleted', () => {
  const local = bundle({ notes: [note('l')] });
  const remote = bundle({ conversations: [conv('c1'), conv('r')], notes: [note('r')] });
  const merged = mergeWorkspaceBundles(null, local, remote);
  assert.deepEqual(merged.notes.map((n) => n.id).sort(), ['l', 'r']);
  assert.deepEqual(merged.conversations.map((c) => c.id).sort(), ['c1', 'r']);
});

test('tools: the side that changed them', () => {
  const base = bundle();
  const remote = bundle({ enabledToolIds: ['documents', 'notes'] });
  assert.deepEqual(mergeWorkspaceBundles(base, base, remote).enabledToolIds, ['documents', 'notes']);
  const local = bundle({ enabledToolIds: [] });
  assert.deepEqual(mergeWorkspaceBundles(base, local, remote).enabledToolIds, []);
});

test('the active thread falls back when the merge removed it', () => {
  const base = bundle({ conversations: [conv('c1'), conv('c2')] });
  const local = bundle({ conversations: [conv('c1'), conv('c2')], activeConversationId: 'c2' });
  const remote = bundle({ conversations: [conv('c1')] });
  const merged = mergeWorkspaceBundles(base, local, remote);
  assert.deepEqual(merged.conversations.map((c) => c.id), ['c1']);
  assert.equal(merged.activeConversationId, 'c1');
});

test('the work graph overlay merges node by node, position by position, edge by edge', () => {
  const ov = (over: Partial<WorkGraphOverlay>): WorkGraphOverlay => ({
    version: 3,
    addedNodes: [],
    addedEdges: [],
    nodePatches: {},
    positions: {},
    ...over,
  });
  const base = ov({ positions: { a: { x: 0, y: 0 } }, addedEdges: [{ fromId: 'a', toId: 'b' }], removedNodeIds: ['z'] });
  const local = ov({
    positions: { a: { x: 5, y: 5 } },
    addedEdges: [{ fromId: 'a', toId: 'b' }, { fromId: 'b', toId: 'c' }],
    removedNodeIds: ['z', 'y'],
    updatedAt: '2026-12-31T01:00:00.000Z',
  });
  const remote = ov({
    positions: { a: { x: 0, y: 0 }, n: { x: 1, y: 1 } },
    addedEdges: [],
    nodePatches: { a: { title: 'there' } },
    removedNodeIds: ['z'],
    updatedAt: '2026-12-31T02:00:00.000Z',
  });
  const m = mergeWorkGraphOverlay(base, local, remote)!;
  assert.deepEqual(m.positions, { a: { x: 5, y: 5 }, n: { x: 1, y: 1 } });
  assert.deepEqual(m.addedEdges, [{ fromId: 'b', toId: 'c' }], 'a link removed there is removed; one added here stays');
  assert.deepEqual(m.nodePatches, { a: { title: 'there' } });
  assert.deepEqual(m.removedNodeIds, ['z', 'y']);
  assert.equal(m.updatedAt, '2026-12-31T02:00:00.000Z');
  assert.equal(mergeWorkGraphOverlay(undefined, local, undefined), local);
  assert.equal(mergeWorkGraphOverlay(base, undefined, remote), remote, 'a dropped overlay does not win over a changed one');
});

test('the helpers never change their arguments', () => {
  const b = [{ id: 'a', v: 1 }];
  const l = [{ id: 'a', v: 2 }, { id: 'n', v: 0 }];
  const r = [{ id: 'r', v: 3 }, { id: 'a', v: 1 }];
  const snapshot = JSON.stringify([b, l, r]);
  assert.deepEqual(mergeById(b, l, r), [{ id: 'r', v: 3 }, { id: 'a', v: 2 }, { id: 'n', v: 0 }]);
  assert.deepEqual(mergeRecord({ k: 1 }, { k: 1, x: 2 }, {}), { x: 2 });
  assert.deepEqual(mergeSet(['a'], ['a', 'b'], ['c']), ['b', 'c']);
  assert.equal(JSON.stringify([b, l, r]), snapshot);
});

test('an item that only lists its keys in another order is unchanged', () => {
  const base = bundle({ notes: [note('a')] });
  const reordered = { ...note('a') } as Record<string, unknown>;
  const flipped = Object.fromEntries(Object.entries(reordered).reverse()) as unknown as Note;
  const local = bundle({ notes: [flipped] });
  const remote = bundle({ notes: [note('a', 'edited there')] });
  assert.equal(mergeWorkspaceBundles(base, local, remote).notes[0].content, 'edited there');
});

test('after a merged save the tab shows the other tab\'s thread and keeps an edit made meanwhile', () => {
  const snapshot = (convs: Conv[]) => ({
    projects: bundle().projects,
    conversations: convs,
    activeProjectId: 'p',
    activeConversationId: convs[0].id,
    legacyChatRelationOverlay: { kept: true },
  });
  const sent = bundle({ conversations: [conv('mine'), conv('c1')] });
  const merged = bundle({ conversations: [conv('theirs'), conv('mine'), conv('c1')] });
  // While the save was out, the tab added another thread
  const live = conv('mine', { messages: [{ ...msg('img'), attachments: [{ id: 'a', previewDataUrl: 'data:x' }] as never }] });
  const current = { snapshot: snapshot([conv('newer'), conv('mine'), conv('c1')]), notes: [], enabledToolIds: ['documents'] as never };
  const out = adoptMergedWorkspace(sent, current, merged);
  assert.ok(out);
  assert.deepEqual(out.state.snapshot.conversations.map((c) => c.id).sort(), ['c1', 'mine', 'newer', 'theirs']);
  assert.equal(out.matchesSaved, false, 'the meanwhile edit still needs a save');
  assert.deepEqual((out.state.snapshot as { legacyChatRelationOverlay?: unknown }).legacyChatRelationOverlay, { kept: true });

  // Nothing new elsewhere and nothing new here: nothing to adopt
  assert.equal(adoptMergedWorkspace(sent, { ...current, snapshot: snapshot([conv('mine'), conv('c1')]) }, sent), null);

  // A thread the merge left alone keeps the tab's in-memory copy (image previews included)
  const withPreview = { ...current, snapshot: snapshot([live, conv('c1')]) };
  const sent2 = buildWorkspaceBundleFor(withPreview);
  const merged2 = { ...sent2, conversations: [conv('theirs'), ...sent2.conversations] };
  const out2 = adoptMergedWorkspace(sent2, withPreview, merged2);
  assert.ok(out2);
  assert.equal(out2.matchesSaved, true);
  assert.equal(out2.state.snapshot.conversations.find((c) => c.id === 'mine'), live);
});

function buildWorkspaceBundleFor(s: { snapshot: Parameters<typeof buildWorkspaceBundle>[0]; notes: Note[]; enabledToolIds: never }) {
  return buildWorkspaceBundle(s.snapshot, s.notes, s.enabledToolIds);
}
