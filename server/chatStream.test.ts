import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerChatStreamRoute } from './chatStreamRoute.ts';

// The fake model streams one chunk and then fails, so the route takes its error path and records no usage.
function fakeClient() {
  return {
    models: {
      async generateContentStream() {
        return (async function* () {
          yield { text: 'hello from the model' };
          throw new Error('boom: stream broke');
        })();
      },
    },
  } as never;
}

test('chat stream sends model output and errors to a client that is still connected', async (t) => {
  const app = express();
  app.use(express.json());
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: false,
    runRatCorePython: async () => ({ ok: false, reason: 'unused' }),
    getAiClient: fakeClient,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;

  const res = await fetch(`http://127.0.0.1:${port}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], bypassDiet: true }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(res.status, 200);
  const text = await res.text(); // resolves only once the server ends the response
  assert.match(text, /"type":"delta","text":"hello from the model"/);
  assert.match(text, /"type":"error".*boom: stream broke/);
});
