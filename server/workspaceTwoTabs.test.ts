import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerLocalStoreRoutes } from './localStore.ts';
import { webStateFile } from './env.ts';
import { normalizeWorkspaceBundle, type PersistedWorkspaceBundle } from '../src/engine/workspaceSync.ts';
import { saveWorkspaceMerging } from '../src/engine/workspaceMerge.ts';

type Conv = PersistedWorkspaceBundle['conversations'][number];
const conv = (id: string): Conv => ({
  id,
  projectId: 'p',
  title: id,
  archived: false,
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
  messages: [],
});
const note = (id: string) =>
  ({ id, title: id, content: id, tags: [], createdAt: '2026-12-30T00:00:00.000Z', updatedAt: '2026-12-30T00:00:00.000Z' }) as PersistedWorkspaceBundle['notes'][number];

test('two tabs that loaded the same workspace both save, and neither loses the other\'s thread or note', async (t) => {
  fs.rmSync(webStateFile('.rat_workspace.json'), { force: true });
  const app = express();
  app.use(express.json({ limit: '12mb' }));
  registerLocalStoreRoutes(app);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workspace`;
  const put = (body: unknown) =>
    fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const load = async () => {
    const data = (await (await fetch(url)).json()) as { workspace: unknown; revision: number };
    return { base: normalizeWorkspaceBundle(data.workspace)!, revision: data.revision };
  };

  const seed: PersistedWorkspaceBundle = {
    version: 1,
    updatedAt: '2026-12-30T00:00:00.000Z',
    projects: [{ id: 'p', name: 'P', description: '', createdAt: 'x', updatedAt: 'x' }],
    activeProjectId: 'p',
    conversations: [conv('shared')],
    activeConversationId: 'shared',
    notes: [note('old-note')],
    enabledToolIds: ['documents'],
  };
  assert.equal((await put(seed)).status, 200);

  const tabA = await load();
  const tabB = await load();

  // Tab A adds a thread and saves.
  const a = await saveWorkspaceMerging({
    local: { ...tabA.base, conversations: [conv('from-a'), ...tabA.base.conversations] },
    base: tabA.base,
    baseRevision: tabA.revision,
    put,
  });
  assert.equal(a.ok, true);

  // Tab B, still on the old revision, adds a note and deletes the old one.
  const b = await saveWorkspaceMerging({
    local: { ...tabB.base, notes: [note('from-b')] },
    base: tabB.base,
    baseRevision: tabB.revision,
    put,
  });
  assert.equal(b.ok, true);

  const after = await load();
  assert.deepEqual(after.base.conversations.map((c) => c.id), ['from-a', 'shared']);
  assert.deepEqual(after.base.notes.map((n) => n.id), ['from-b']);
  assert.equal(after.revision, 3);
});
