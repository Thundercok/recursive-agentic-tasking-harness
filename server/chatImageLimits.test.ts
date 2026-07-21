import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerChatStreamRoute } from './chatStreamRoute.ts';

// Images past the sixth, an image over the size Gemini is sent, or one of a type it is not sent
// (HEIC from a phone) were left out of the request without a word, and the answer ignored them.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('chat refuses images it would otherwise leave out silently', async (t) => {
  let calls = 0;
  const app = express();
  app.use(express.json({ limit: '30mb' }));
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: false,
    runRatCorePython: (async () => ({ ok: false, reason: 'x' })) as never,
    getAiClient: () =>
      ({
        models: {
          async generateContentStream() {
            calls += 1;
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
  const post = (images: unknown[]) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'compare these', images, bypassDiet: true }),
    });

  const eight = await post(Array.from({ length: 8 }, () => ({ mimeType: 'image/png', data: PNG })));
  assert.equal(eight.status, 400);
  assert.match(((await eight.json()) as { error: string }).error, /8 .*6/);

  const heic = await post([{ name: 'IMG_0001.HEIC', mimeType: 'image/heic', data: PNG }]);
  assert.equal(heic.status, 415);
  assert.match(((await heic.json()) as { error: string }).error, /IMG_0001\.HEIC.*image\/heic/);

  const big = await post([{ name: 'scan.png', mimeType: 'image/png', data: 'A'.repeat(8_100_000) }]);
  assert.equal(big.status, 413);
  assert.match(((await big.json()) as { error: string }).error, /scan\.png/);

  assert.equal(calls, 0);
  const ok = await post([{ mimeType: 'image/png', data: PNG }]);
  assert.equal(ok.status, 200);
  await ok.text();
});
