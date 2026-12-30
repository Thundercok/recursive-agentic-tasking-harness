import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreDiagnosticsRoutes } from './ratCoreDiagnosticsRoutes.ts';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';
import { openChatFor } from '../src/engine/openChat.ts';
import type { WorkNode } from '../src/engine/workGraph.ts';

// The drawer's status, cli-state and cli-action doctor/skills read the server's own folder (Path(".")), not the
// chat the user had open. They now pass the open chat (project + chatId) to the script, and status caches per chat.
test('status, cli-state and cli-action pass the open chat to rat; status caches per chat', async (t) => {
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '0';
  t.after(() => {
    if (saved === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = saved;
  });
  const seen: Record<string, unknown>[] = [];
  const fake = {
    runRatCorePython: async (_script: string, payload: Record<string, unknown>) => {
      seen.push(payload);
      return { ok: true, data: { available: true, runtimes: [], route: null, chat_health: null, ok: true } };
    },
  } as unknown as ReturnType<typeof createRatCoreExecutors>;
  const app = express();
  app.use(express.json());
  registerRatCoreDiagnosticsRoutes(app, fake);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  await fetch(`${base}/api/rat-core/status?project=proj&chatId=c1`);
  await fetch(`${base}/api/rat-core/status?project=proj&chatId=c2`);
  await fetch(`${base}/api/rat-core/status?project=proj&chatId=c1`); // cached: same chat
  assert.deepEqual(seen, [
    { project: 'proj', chatId: 'c1' },
    { project: 'proj', chatId: 'c2' },
  ]);
  seen.length = 0;
  await fetch(`${base}/api/rat/cli-state?project=proj&chatId=c1`);
  await fetch(`${base}/api/rat/cli-action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'doctor', project: 'proj', chatId: 'c1' }),
  });
  assert.deepEqual(seen[0], { project: 'proj', chatId: 'c1' });
  assert.equal(seen[1].project, 'proj');
  assert.equal(seen[1].chatId, 'c1');
});

test('openChatFor names a RAT chat by its id, and only the project of another app or a stack', () => {
  const node = { id: 'c1', repoId: 'proj' } as WorkNode;
  assert.deepEqual(openChatFor(node, 'other'), { project: 'proj', chatId: 'c1' });
  assert.deepEqual(openChatFor({ ...node, source: 'claude' }, 'other'), { project: 'proj', chatId: '' });
  assert.deepEqual(openChatFor({ ...node, isCollapsedStack: true }, 'other'), { project: 'proj', chatId: '' });
  assert.deepEqual(openChatFor(null, 'repo'), { project: 'repo', chatId: '' });
});
