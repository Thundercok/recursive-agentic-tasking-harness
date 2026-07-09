import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerAiRoutes } from './aiRoutes.ts';
import { normalizeChatBody } from './chatBody.ts';

// Wrong field types must give a 400 or be ignored, never a 500 from a crash inside the handler.

async function startApp(t: { after: (fn: () => Promise<void>) => void }) {
  const app = express();
  app.use(express.json());
  registerAiRoutes(app, {
    pythonRunner: null,
    hasRatCore: false,
    runRatCorePython: async () => ({ ok: false, reason: 'unused' }),
    getAiClient: () =>
      ({
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'ok' };
            })();
          },
        },
      }) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  return (path: string, body: unknown) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
}

test('ask and translate reject non-string input with 400', async (t) => {
  const post = await startApp(t);
  for (const body of [{ query: 5 }, { query: ['a'] }, { query: { a: 1 } }, ['x'], 'just text']) {
    const r = await post('/api/ask', body);
    assert.equal(r.status, 400, `ask ${JSON.stringify(body)}`);
  }
  for (const body of [{ text: 5 }, { text: { a: 1 } }, null]) {
    const r = await post('/api/translate', body);
    assert.equal(r.status, 400, `translate ${JSON.stringify(body)}`);
  }
});

test('chat stream ignores badly typed optional fields', async (t) => {
  const prev = process.env.RAT_STUB_MODE;
  t.after(() => {
    if (prev === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = prev;
  });
  const post = await startApp(t);
  const bad = {
    messages: [null, 7, { role: 'user', content: 'hi' }],
    projectName: 5,
    mode: 3,
    attachments: [null, { name: 9 }],
    docNames: [1, null, 'a.pdf'],
    projectContext: { projectName: 4, activeLane: 2, docNames: 'x' },
    bypassDiet: true,
  };
  for (const stub of ['1', '0']) {
    process.env.RAT_STUB_MODE = stub;
    const r = await post('/api/chat/stream', bad);
    const text = await r.text();
    assert.equal(r.status, 200, `stub=${stub}: ${text.slice(0, 200)}`);
    assert.doesNotMatch(text, /"type":"error"/, `stub=${stub}: ${text.slice(0, 300)}`);
  }
  process.env.RAT_STUB_MODE = '0';
  const r = await post('/api/chat/stream', { messages: 'hi' });
  assert.equal(r.status, 400);
});

test('normalizeChatBody keeps well-typed fields', () => {
  const b = normalizeChatBody({
    messages: [{ role: 'user', content: 'x', extra: 1 }],
    projectContext: { projectName: 'P', docNames: ['d'] },
    bypassDiet: 'yes',
  });
  assert.deepEqual(b.messages, [{ role: 'user', content: 'x' }]);
  assert.equal(b.projectContext?.projectName, 'P');
  assert.deepEqual(b.projectContext?.docNames, ['d']);
  assert.equal(b.bypassDiet, false);
});
