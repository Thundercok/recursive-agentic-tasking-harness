import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerLocalStoreRoutes } from './localStore.ts';
import { webStateFile } from './env.ts';

async function serve(t: test.TestContext) {
  fs.rmSync(webStateFile('.rat_workspace.json'), { force: true });
  const app = express();
  app.use(express.json({ limit: '12mb' }));
  registerLocalStoreRoutes(app);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workspace`;
  const put = (body: Record<string, unknown>) =>
    fetch(base, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { base, put };
}

const bundle = (threads: string[], extra: Record<string, unknown> = {}) => ({
  version: 1,
  updatedAt: '2026-12-31T00:00:00.000Z',
  projects: [{ id: 'p' }],
  activeProjectId: 'p',
  conversations: threads.map((id) => ({ id, projectId: 'p', messages: [] })),
  activeConversationId: threads[0],
  notes: [],
  enabledToolIds: ['documents'],
  ...extra,
});

test('a save based on an old revision is refused with 409 and the current workspace, not written over it', async (t) => {
  const { base, put } = await serve(t);
  const first = (await (await fetch(base)).json()) as { revision: number; exists: boolean };
  assert.equal(first.exists, false);
  assert.equal(first.revision, 0);

  // Tab A and tab B both loaded revision 0. A saves first.
  const a = await put(bundle(['from-a'], { baseRevision: 0 }));
  assert.equal(a.status, 200);
  const aBody = (await a.json()) as { ok: boolean; revision: number };
  assert.equal(aBody.revision, 1);

  // B's save is based on 0: refused, and A's thread is still there.
  const b = await put(bundle(['from-b'], { baseRevision: 0 }));
  assert.equal(b.status, 409);
  const conflict = (await b.json()) as { ok: boolean; conflict: boolean; revision: number; workspace: { conversations: { id: string }[] } };
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.revision, 1);
  assert.deepEqual(conflict.workspace.conversations.map((c) => c.id), ['from-a']);
  const after = (await (await fetch(base)).json()) as { revision: number; workspace: { conversations: { id: string }[] } };
  assert.deepEqual(after.workspace.conversations.map((c) => c.id), ['from-a']);

  // B merges and saves on the revision it was given.
  const retry = await put(bundle(['from-b', 'from-a'], { baseRevision: conflict.revision }));
  assert.equal(retry.status, 200);
  assert.equal(((await retry.json()) as { revision: number }).revision, 2);
});

test('a save without a revision (an older Desk) still writes, and the client cannot set the revision', async (t) => {
  const { base, put } = await serve(t);
  assert.equal((await put(bundle(['x'], { revision: 99 }))).status, 200);
  assert.equal((await put(bundle(['y']))).status, 200);
  const got = (await (await fetch(base)).json()) as { revision: number; workspace: { conversations: { id: string }[] } };
  assert.equal(got.revision, 2);
  assert.deepEqual(got.workspace.conversations.map((c) => c.id), ['y']);
  assert.equal((await put(bundle(['z'], { baseRevision: '2' }))).status, 400);
  assert.equal((await put(bundle(['z'], { baseRevision: -1 }))).status, 400);
  assert.equal((await put(bundle(['z'], { baseRevision: 2 }))).status, 200);
});

test('the workspace file is written atomically (temp file, then rename)', () => {
  const src = fs.readFileSync(new URL('./localStore.ts', import.meta.url), 'utf8');
  assert.match(src, /writeJsonAtomic\(WORKSPACE_STORE_FILE, normalized\)/);
  assert.match(src, /fs\.renameSync\(tmp, filePath\)/);
});

// A file written before revisions existed has no revision. A tab whose first load failed knows no revision and
// sends 0; that must not count as having read the file, or the save wipes the threads on disk.
test('a revision-less workspace file is never matched by a save that did not load it', async (t) => {
  const { base, put } = await serve(t);
  const file = webStateFile('.rat_workspace.json');
  fs.writeFileSync(file, JSON.stringify(bundle(['old-thread'])), 'utf8');

  const blind = await put(bundle([], { baseRevision: 0 }));
  assert.equal(blind.status, 409, 'base 0 means "no file known"; a file is there');
  const conflict = (await blind.json()) as { revision: number; workspace: { conversations: { id: string }[] } };
  assert.deepEqual(conflict.workspace.conversations.map((c) => c.id), ['old-thread']);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as { conversations: { id: string }[] };
  assert.deepEqual(onDisk.conversations.map((c) => c.id), ['old-thread'], 'the thread on disk is still there');

  // A tab that did load it got a revision it can save on
  const loaded = (await (await fetch(base)).json()) as { revision: number; exists: boolean };
  assert.equal(loaded.exists, true);
  assert.equal(loaded.revision, conflict.revision);
  assert.ok(loaded.revision > 0);
  const ok = await put(bundle(['old-thread', 'new-thread'], { baseRevision: loaded.revision }));
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { revision: number }).revision, loaded.revision + 1);

  // An older Desk (no baseRevision) saves as before
  fs.writeFileSync(file, JSON.stringify(bundle(['legacy'])), 'utf8');
  assert.equal((await put(bundle(['legacy', 'more']))).status, 200);
});

test('the Desk whose first load failed merges with the file on disk instead of wiping it', async (t) => {
  const { put } = await serve(t);
  const { saveWorkspaceMerging } = await import('../src/engine/workspaceMerge.ts');
  const { normalizeWorkspaceBundle } = await import('../src/engine/workspaceSync.ts');
  const file = webStateFile('.rat_workspace.json');
  fs.writeFileSync(file, JSON.stringify(bundle(['old-thread'])), 'utf8');
  const local = normalizeWorkspaceBundle(bundle(['typed-offline']))!;
  // What useWorkspacePersistence sends when its GET failed: no base copy, revision unknown
  const result = await saveWorkspaceMerging({ local, base: null, baseRevision: 0, put: (body) => put(body as unknown as Record<string, unknown>) });
  assert.equal(result.ok, true);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as { conversations: { id: string }[] };
  assert.deepEqual(onDisk.conversations.map((c) => c.id).sort(), ['old-thread', 'typed-offline']);
});
