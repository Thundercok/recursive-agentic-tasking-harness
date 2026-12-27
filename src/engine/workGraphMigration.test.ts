import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWorkGraphWorkspace,
  createEmptyWorkGraphOverlay,
  formatNodeEvidence,
  normalizeWorkGraphOverlay,
  type WorkGraphOverlay,
} from './workGraph';
import {
  createDefaultSnapshot,
  loadWorkspaceSnapshot,
  saveWorkspaceSnapshot,
  WORKSPACE_STORAGE_KEY,
} from './workspaceStore';
import {
  buildWorkspaceBundle,
  normalizeWorkspaceBundle,
  reconcileWorkspaceBundles,
} from './workspaceSync';
import type { LineData } from './line';

// Work-graph migration (7844d2b "migrate chat relation graph to work graph"): the persisted overlay key changed from
// `chatRelationOverlay` to `workGraphOverlay` with no reader for the old key, and the overlay is only checked
// shallowly. These tests pin what a migration must not do: destroy a user's saved graph, or crash on a saved node.

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => (data.has(k) ? (data.get(k) as string) : null),
    key: (i: number) => Array.from(data.keys())[i] ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
  } as Storage;
}

function withStorage<T>(fn: (s: Storage) => T): T {
  const g = globalThis as { localStorage?: Storage };
  const prev = g.localStorage;
  const s = memoryStorage();
  g.localStorage = s;
  try {
    return fn(s);
  } finally {
    if (prev === undefined) delete g.localStorage;
    else g.localStorage = prev;
  }
}

const EMPTY_LINE: LineData = { projects: [] } as unknown as LineData;

const LEGACY_OVERLAY = {
  version: 2,
  addedChats: [{ id: 'chat-a', title: 'Fix auth', role: 'helper' }],
  confirmedEdges: [{ id: 'e1', fromId: 'chat-a', toId: 'chat-b', kind: 'serves' }],
  removedEdgeIds: [],
  dismissedSuggestionIds: [],
  acknowledgedHandoffIds: [],
  nodePatches: { 'chat-a': { title: 'Fix auth (renamed)' } },
  foldBacks: [],
  nodeOffsets: {},
  collapsedAnchorIds: [],
};

test('a pre-7844d2b chatRelationOverlay in localStorage survives one load + save (not silently erased)', () => {
  withStorage((storage) => {
    const snap = createDefaultSnapshot('2026-12-01T00:00:00.000Z');
    storage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({ ...snap, chatRelationOverlay: LEGACY_OVERLAY }));

    const loaded = loadWorkspaceSnapshot();
    saveWorkspaceSnapshot(loaded); // what the 400 ms local mirror does right after the first render

    const after = JSON.parse(storage.getItem(WORKSPACE_STORAGE_KEY) as string) as Record<string, unknown>;
    const kept = after.chatRelationOverlay ?? after.legacyChatRelationOverlay;
    assert.deepEqual(
      kept,
      LEGACY_OVERLAY,
      'the user-edited chat relation overlay was dropped on the first save after the upgrade'
    );
  });
});

test('normalizeWorkGraphOverlay is idempotent and survives a JSON round trip', () => {
  const raw = {
    version: 2,
    addedNodes: [
      {
        id: 'n1', repoId: 'r', title: 'T', parentIds: [], summary: 's', status: 'queued', step: 'do',
        agent: 'claude', files: [{ path: 'a.ts', added: 1 }], updatedMinutesAgo: 0, createdOrder: 0,
      },
    ],
    addedEdges: [{ fromId: 'x', toId: 'n1' }],
    nodePatches: { n1: { title: 'T2' } },
    positions: { n1: { x: 10.4, y: 20.6 } },
  };
  const once = normalizeWorkGraphOverlay(raw);
  assert.ok(once);
  const twice = normalizeWorkGraphOverlay(JSON.parse(JSON.stringify(once)));
  assert.deepEqual(twice, once);
  assert.deepEqual(once.positions.n1, { x: 10, y: 21 });
});

test('a legacy chatRelationOverlay (also "version: 2") is never accepted as a work graph overlay', () => {
  // Both schemas claim version 2; a legacy blob fed to the new normalizer must not become an empty-but-"valid" overlay.
  const out = normalizeWorkGraphOverlay(LEGACY_OVERLAY);
  assert.equal(out, null, `legacy overlay normalized to ${JSON.stringify(out)}`);
});

test('a saved overlay node without `files` does not crash buildWorkGraphWorkspace', () => {
  const overlay = normalizeWorkGraphOverlay({
    version: 2,
    addedNodes: [{ id: 'n1', repoId: 'repo', title: 'Imported step', parentIds: [] }],
    addedEdges: [],
    nodePatches: {},
    positions: {},
  });
  assert.ok(overlay, 'normalizer accepted the node');
  assert.doesNotThrow(() =>
    buildWorkGraphWorkspace({ sampleRepos: [], lineData: EMPTY_LINE, liveAvailable: false, overlay })
  );
});

test('a saved node patch with wrong field types is dropped, not applied', () => {
  const overlay = normalizeWorkGraphOverlay({
    version: 2,
    addedNodes: [
      {
        id: 'n1', repoId: 'repo', title: 'Step', parentIds: [], summary: '', status: 'running', step: 'do',
        agent: 'claude', files: [], updatedMinutesAgo: 0, createdOrder: 0,
      },
    ],
    addedEdges: [],
    nodePatches: { n1: { files: 'not-an-array', parentIds: 'abc', status: 'exploded' } },
    positions: {},
  }) as WorkGraphOverlay;
  const ws = buildWorkGraphWorkspace({ sampleRepos: [], lineData: EMPTY_LINE, liveAvailable: false, overlay });
  const node = ws.repos[0].nodes[0];
  assert.deepEqual(node.parentIds, [], `parentIds became ${JSON.stringify(node.parentIds)}`);
  assert.doesNotThrow(() => formatNodeEvidence(node));
});

test('a workspace whose overlay the server already holds hydrates as "server", not as an offline merge on every load', () => {
  const snap = createDefaultSnapshot('2026-12-01T00:00:00.000Z');
  const overlay: WorkGraphOverlay = { ...createEmptyWorkGraphOverlay(), positions: { n1: { x: 1, y: 2 } } };
  const withOverlay = { ...snap, workGraphOverlay: overlay };
  const server = buildWorkspaceBundle(withOverlay, [], ['documents'], '2026-12-02T00:00:00.000Z');
  // The browser mirror holds the same overlay; buildWorkspaceBundle stamps it "now" as useWorkspacePersistence does.
  const browser = buildWorkspaceBundle(withOverlay, [], ['documents']);
  const { source } = reconcileWorkspaceBundles(browser, normalizeWorkspaceBundle(JSON.parse(JSON.stringify(server))));
  assert.equal(source, 'server');
});

test('a stale browser overlay does not overwrite a newer overlay saved on the server by another device', () => {
  const snap = createDefaultSnapshot('2026-12-01T00:00:00.000Z');
  const phoneOverlay: WorkGraphOverlay = { ...createEmptyWorkGraphOverlay(), positions: { n1: { x: 500, y: 500 } } };
  const laptopStale: WorkGraphOverlay = { ...createEmptyWorkGraphOverlay(), positions: { n1: { x: 1, y: 1 } } };
  const server = buildWorkspaceBundle({ ...snap, workGraphOverlay: phoneOverlay }, [], [], '2026-12-20T00:00:00.000Z');
  const laptop = buildWorkspaceBundle({ ...snap, workGraphOverlay: laptopStale }, [], []);
  const { resolved } = reconcileWorkspaceBundles(laptop, server);
  assert.deepEqual(resolved.workGraphOverlay?.positions, phoneOverlay.positions);
});

// Version 3: the work graph overlay got a version of its own. Version 2 is read from two shapes: the interim work
// graph overlay (same fields, migrated) and the pre-7844d2b chat relation overlay (never a work graph overlay).

const INTERIM_V2_OVERLAY = {
  version: 2,
  updatedAt: '2026-12-20T10:00:00.000Z',
  addedNodes: [
    {
      id: 'n1', repoId: 'repo', title: 'Added step', parentIds: ['root'], summary: 's', status: 'queued', step: 'do',
      agent: 'claude', files: [{ path: 'a.ts', added: 3, removed: 1 }], updatedMinutesAgo: 5, createdOrder: 0,
    },
  ],
  addedEdges: [{ fromId: 'root', toId: 'n1' }],
  nodePatches: { root: { title: 'Renamed' } },
  positions: { n1: { x: 40, y: 80 } },
};

test('an interim version 2 work graph overlay is read as version 3 with nothing else changed', () => {
  const out = normalizeWorkGraphOverlay(INTERIM_V2_OVERLAY);
  assert.ok(out);
  assert.equal(out.version, 3);
  assert.deepEqual({ ...out, version: 2 }, INTERIM_V2_OVERLAY);
  assert.equal(createEmptyWorkGraphOverlay().version, 3);
});

test('migrating a version 2 overlay is idempotent and survives JSON round trips', () => {
  const once = normalizeWorkGraphOverlay(INTERIM_V2_OVERLAY);
  const twice = normalizeWorkGraphOverlay(JSON.parse(JSON.stringify(once)));
  const thrice = normalizeWorkGraphOverlay(JSON.parse(JSON.stringify(twice)));
  assert.deepEqual(twice, once);
  assert.deepEqual(thrice, once);
});

test('an overlay from a newer Desk (unknown version) is not read as this one', () => {
  assert.equal(normalizeWorkGraphOverlay({ ...INTERIM_V2_OVERLAY, version: 4 }), null);
  assert.equal(normalizeWorkGraphOverlay({ ...INTERIM_V2_OVERLAY, version: '3' }), null);
});

test('localStorage with a version 2 work graph and the old chat relation overlay: load + save + load keeps both', () => {
  withStorage((storage) => {
    const snap = createDefaultSnapshot('2026-12-01T00:00:00.000Z');
    storage.setItem(
      WORKSPACE_STORAGE_KEY,
      JSON.stringify({ ...snap, workGraphOverlay: INTERIM_V2_OVERLAY, chatRelationOverlay: LEGACY_OVERLAY })
    );
    const first = loadWorkspaceSnapshot();
    assert.equal(first.workGraphOverlay?.version, 3);
    saveWorkspaceSnapshot(first);
    const second = loadWorkspaceSnapshot();
    assert.deepEqual(second.workGraphOverlay, first.workGraphOverlay);
    assert.deepEqual(second.legacyChatRelationOverlay, LEGACY_OVERLAY);
    const raw = JSON.parse(storage.getItem(WORKSPACE_STORAGE_KEY) as string) as Record<string, unknown>;
    assert.equal((raw.workGraphOverlay as { version: number }).version, 3, 'the saved copy is still version 2');
  });
});

test('a version 3 overlay survives the server bundle round trip', () => {
  const snap = createDefaultSnapshot('2026-12-01T00:00:00.000Z');
  const overlay = normalizeWorkGraphOverlay(INTERIM_V2_OVERLAY) as WorkGraphOverlay;
  const bundle = buildWorkspaceBundle({ ...snap, workGraphOverlay: overlay }, [], ['documents'], '2026-12-21T00:00:00.000Z');
  const back = normalizeWorkspaceBundle(JSON.parse(JSON.stringify(bundle)));
  assert.ok(back);
  assert.deepEqual(back.workGraphOverlay, overlay);
});

test('a server file still holding a version 2 overlay and a browser holding the same one as version 3 agree', () => {
  const snap = createDefaultSnapshot('2026-12-01T00:00:00.000Z');
  const serverRaw = {
    ...buildWorkspaceBundle(snap, [], ['documents'], '2026-12-21T00:00:00.000Z'),
    workGraphOverlay: INTERIM_V2_OVERLAY,
  };
  const server = normalizeWorkspaceBundle(JSON.parse(JSON.stringify(serverRaw)));
  assert.ok(server);
  const browser = buildWorkspaceBundle(
    { ...snap, workGraphOverlay: normalizeWorkGraphOverlay(INTERIM_V2_OVERLAY) as WorkGraphOverlay },
    [],
    ['documents']
  );
  const { source } = reconcileWorkspaceBundles(browser, server);
  assert.equal(source, 'server', 'the same overlay in two versions was taken for an offline edit');
});
