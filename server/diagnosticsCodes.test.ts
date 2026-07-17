import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreDiagnosticsRoutes } from './ratCoreDiagnosticsRoutes.ts';

async function serve(t: test.TestContext, data: Record<string, unknown>) {
  const seen: unknown[] = [];
  const app = express();
  app.use(express.json());
  registerRatCoreDiagnosticsRoutes(app, {
    runRatCorePython: (async (_script: string, stdin: unknown) => {
      seen.push(stdin);
      return { ok: true, data };
    }) as never,
    runRatCorePythonStream: (async () => ({ ok: false, reason: 'unused' })) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

test('/api/rat-core/raw: a task id with no raw log answers 404, not 200', async (t) => {
  const { base } = await serve(t, { ok: false, error: 'Raw log not found' });
  const res = await fetch(`${base}/api/rat-core/raw?taskId=rat-claude-000000`);
  assert.equal(res.status, 404);
  assert.match(((await res.json()) as { error: string }).error, /not found/i);
});

// An unknown agent used to get agy-claude's model list back, labelled agy-claude, with 200.
test('/api/rat-core/models: an unknown agent is a 400 that lists the known ones', async (t) => {
  const { base, seen } = await serve(t, { ok: true, models: [] });
  const res = await fetch(`${base}/api/rat-core/models?agent=codex`);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string };
  assert.match(body.error, /codex/);
  assert.match(body.error, /agy-claude/);
  assert.equal(seen.length, 0, 'rat must not be asked about an agent it does not have');

  const ok = await fetch(`${base}/api/rat-core/models?agent=Claude`);
  assert.equal(ok.status, 200);
  const dflt = await fetch(`${base}/api/rat-core/models`);
  assert.equal(dflt.status, 200);
});
