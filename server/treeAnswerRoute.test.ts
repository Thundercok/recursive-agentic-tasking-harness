import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';

test('POST /api/rat-core/trees/:id/answer validates tree id and non-empty answer', async (t) => {
  const { app } = await createApp({ apiOnly: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const headers = {
    'content-type': 'application/json',
    origin,
  };

  const badIdRes = await fetch(`${origin}/api/rat-core/trees/not-valid-id!/answer`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ answer: 'Use SIGTERM' }),
  });
  assert.equal(badIdRes.status, 400);
  const badIdJson = (await badIdRes.json()) as { error?: string };
  assert.match(badIdJson.error || '', /invalid tree id/i);

  const emptyAnswerRes = await fetch(`${origin}/api/rat-core/trees/abcd1234/answer`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ answer: '   ' }),
  });
  assert.equal(emptyAnswerRes.status, 400);
  const emptyAnswerJson = (await emptyAnswerRes.json()) as { error?: string };
  assert.match(emptyAnswerJson.error || '', /answer cannot be empty/i);

  const longAnswerRes = await fetch(`${origin}/api/rat-core/trees/abcd1234/answer`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ answer: 'x'.repeat(4001) }),
  });
  assert.equal(longAnswerRes.status, 400);
});
