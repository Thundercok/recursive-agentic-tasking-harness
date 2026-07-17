import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerChatStreamRoute } from './chatStreamRoute.ts';

// A Gemini stream that stopped sending (network stall, a hung upstream) kept the chat spinning
// forever: nothing on the server ever gave up on it.
test('a chat stream that stalls ends with an error event instead of hanging', { timeout: 20_000 }, async (t) => {
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '0';
  const app = express();
  app.use(express.json());
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: false,
    runRatCorePython: (async () => ({ ok: false, reason: 'unused' })) as never,
    streamIdleMs: 300,
    getAiClient: () =>
      ({
        models: {
          generateContentStream: async () =>
            (async function* () {
              yield { text: 'Hello' };
              await new Promise(() => {}); // never sends again
            })(),
        },
      }) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (saved === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = saved;
  });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'hi', bypassDiet: true }),
    signal: AbortSignal.timeout(5000),
  });
  const text = await res.text();
  assert.match(text, /"type":"error"/);
  assert.match(text, /stopped sending|no data/i);
});
