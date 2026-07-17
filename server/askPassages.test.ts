import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerAiRoutes } from './aiRoutes.ts';

test('/api/ask skips passages with no text instead of failing with a 500', async (t) => {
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
  const ask = (passages: unknown[]) =>
    fetch(`http://127.0.0.1:${port}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'what is rat', passages }),
      signal: AbortSignal.timeout(10_000),
    });

  const onlyBlank = await ask([{ docName: 'scan.pdf', pageNumber: 3 }]);
  assert.equal(onlyBlank.status, 200);
  assert.equal((await onlyBlank.json()).found, false);

  const mixed = await ask([{ docName: 'scan.pdf', pageNumber: 3 }, { docId: 'd', docName: 'a.pdf', pageNumber: 1, text: 'RAT routes prompts.' }]);
  assert.equal(mixed.status, 200);
});

// Blank passages are dropped before the model sees them, so its primarySourceIndex counts the kept
// ones; the panel reads it against the list it sent, and cited the wrong page.
test('/api/ask answers primarySourceIndex against the passages the caller sent', async (t) => {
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
  const res = await fetch(`http://127.0.0.1:${port}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query: 'which lane routes prompts',
      passages: [
        { docName: 'scan.pdf', pageNumber: 1 },
        { docName: 'scan.pdf', pageNumber: 2, text: '   ' },
        { docName: 'a.pdf', pageNumber: 5, text: 'Cooking notes about bread.' },
        { docName: 'a.pdf', pageNumber: 9, text: 'The router lane routes prompts to agents.' },
      ],
    }),
  });
  const body = (await res.json()) as { primarySourceIndex: number; title: string };
  assert.match(body.title, /p\. 9/);
  assert.equal(body.primarySourceIndex, 3);
});
