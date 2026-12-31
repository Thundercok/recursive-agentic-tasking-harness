import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreExecutionRoutes } from './ratCoreExecutionRoutes.ts';
import { registerChatStreamRoute } from './chatStreamRoute.ts';
import { ROOT_DIR } from './env.ts';

// The Desk calls none of these routes, but scripts may: /api/rat-core/run, /run/stream and /undo ran in the server's
// own folder (the RAT checkout), and /api/chat/stream's no-Gemini fallback ran build mode there with no worktree,
// editing the RAT install in place. A route that runs an agent now needs a project, which rat resolves the way the
// Desk's routes do, and the chat fallback runs read-only.

type Payload = Record<string, unknown>;

async function listen(t: test.TestContext, app: express.Express): Promise<string> {
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function env(t: test.TestContext, values: Record<string, string | undefined>) {
  const saved = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

async function execRoutes(t: test.TestContext) {
  env(t, { RAT_STUB_MODE: '0', GEMINI_API_KEY: undefined, API_KEY: undefined });
  const sent: Payload[] = [];
  const app = express();
  app.use(express.json());
  const ok = async (_s: unknown, payload: Payload) => {
    sent.push(payload);
    return { ok: true, data: { ok: true, applied: false, message: 'clean', response: 'done' } };
  };
  registerRatCoreExecutionRoutes(app, null, { runRatCorePython: ok as never, runRatCorePythonStream: (async (s: unknown, p: Payload) => ok(s, p)) as never });
  const base = await listen(t, app);
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { sent, post };
}

test('/api/rat-core/run, /run/stream and /undo refuse a request with no project, and never run in the RAT checkout', async (t) => {
  const { sent, post } = await execRoutes(t);
  for (const [path, body] of [
    ['/api/rat-core/run', { prompt: 'fix it' }],
    ['/api/rat-core/run/stream', { prompt: 'fix it' }],
    ['/api/rat-core/undo', { patch: 'diff --git a/x b/x\n', apply: true }],
    ['/api/rat-core/run', { prompt: 'fix it', project: '   ' }],
  ] as const) {
    const res = await post(path, body);
    assert.equal(res.status, 400, path);
    assert.match(res.headers.get('content-type') || '', /application\/json/, path);
    const data = (await res.json()) as { ok: boolean; reason?: string; message?: string };
    assert.equal(data.ok, false);
    assert.match(data.reason ?? data.message ?? '', /project/i, path);
  }
  assert.equal(sent.length, 0, 'nothing ran');

  for (const [path, body] of [
    ['/api/rat-core/run', { prompt: 'fix it', project: 'my-app' }],
    ['/api/rat-core/run/stream', { prompt: 'fix it', project: 'my-app' }],
    ['/api/rat-core/undo', { patch: 'diff --git a/x b/x\n', apply: false, project: 'my-app' }],
  ] as const) {
    await (await post(path, body)).text();
  }
  assert.equal(sent.length, 3);
  for (const p of sent) {
    assert.equal(p.project, 'my-app');
    assert.notEqual(p.workdir, ROOT_DIR);
    assert.equal(p.workdir, undefined, 'the server names the project; rat resolves its folder');
  }
});

test('/api/chat/stream without Gemini: the local agent needs a project and runs read-only', async (t) => {
  env(t, { RAT_STUB_MODE: '0', GEMINI_API_KEY: undefined, API_KEY: undefined });
  const seen: Payload[] = [];
  const app = express();
  app.use(express.json());
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: true,
    runRatCorePython: (async (_s: string, payload: Payload) => {
      seen.push(payload);
      return { ok: true, data: { ok: true, agent: 'claude', response: 'answer', tokens: 3 } };
    }) as never,
  });
  const base = await listen(t, app);
  const post = (body: unknown) =>
    fetch(`${base}/api/chat/stream`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const none = await post({ messages: [{ role: 'user', content: 'rename the module' }] });
  assert.equal(none.status, 400);
  const body = (await none.json()) as { code: string; error: string };
  assert.equal(body.code, 'PROJECT_REQUIRED');
  assert.match(body.error, /project/);
  assert.equal(seen.length, 0);

  const built = await post({ messages: [{ role: 'user', content: 'rename the module' }], project: 'my-app' });
  assert.equal(built.status, 200);
  await built.text();
  const planned = await post({ messages: [{ role: 'user', content: 'plan it' }], project: 'my-app', mode: 'plan' });
  await planned.text();
  assert.equal(seen.length, 2);
  assert.equal(seen[0].project, 'my-app');
  assert.equal(seen[0].workdir, undefined);
  assert.equal(seen[0].mode, 'ask', 'build mode would edit files in place: the fallback answers read-only');
  assert.equal(seen[1].mode, 'plan');
});
