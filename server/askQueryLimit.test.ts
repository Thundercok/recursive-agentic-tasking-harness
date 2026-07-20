import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerAiRoutes } from './aiRoutes.ts';

// A long question was cut to its first 2000 characters without a word: the part asked at the end
// never reached the model, and the answer was about something else.
test('/api/ask refuses a question past its limit instead of answering only its start', async (t) => {
  const prev = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '1';
  t.after(() => {
    if (prev === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = prev;
  });
  const app = express();
  app.use(express.json());
  registerAiRoutes(app, { pythonRunner: null, hasRatCore: false, runRatCorePython: async () => ({ ok: false, reason: 'x' }) });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  const ask = (query: string) =>
    fetch(`http://127.0.0.1:${port}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, passages: [{ docId: 'd', docName: 'a.pdf', pageNumber: 1, text: 'RAT routes prompts.' }] }),
      signal: AbortSignal.timeout(10_000),
    });
  const long = await ask(`${'context sentence. '.repeat(150)}What does RAT route?`);
  assert.equal(long.status, 413);
  assert.match(((await long.json()) as { error: string }).error, /characters/);
  const ok = await ask('What does RAT route?');
  assert.equal(ok.status, 200);
});
