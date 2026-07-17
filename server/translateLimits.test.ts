import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerAiRoutes } from './aiRoutes.ts';

async function serve(t: test.TestContext) {
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '1'; // nothing here may reach a model
  const app = express();
  app.use(express.json({ limit: '12mb' }));
  registerAiRoutes(app, {
    pythonRunner: null,
    hasRatCore: false,
    runRatCorePython: (async () => ({ ok: false, reason: 'unused' })) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (saved === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = saved;
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (body: unknown) =>
    fetch(`${base}/api/translate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

// Text past 12000 characters was cut without a word: the panel showed the whole source beside a
// translation of only its first part.
test('/api/translate refuses text over the limit instead of translating only its start', async (t) => {
  const post = await serve(t);
  const long = 'word '.repeat(3000); // 15000 characters
  const res = await post({ text: long, direction: 'en-vi' });
  assert.equal(res.status, 413);
  const err = ((await res.json()) as { error: string }).error;
  assert.match(err, /14999/); // trimmed length
  assert.match(err, /12000/);

  const ok = await post({ text: 'hello world', direction: 'en-vi' });
  assert.equal(ok.status, 200);
});

// Any direction other than "vi-en" was quietly treated as "en-vi" (so "fr-en" came back in Vietnamese).
test('/api/translate refuses a direction it does not support', async (t) => {
  const post = await serve(t);
  const res = await post({ text: 'bonjour', direction: 'fr-en' });
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as { error: string }).error, /en-vi.*vi-en|vi-en.*en-vi/);
  const dflt = await post({ text: 'hello' });
  assert.equal(dflt.status, 200, 'no direction still means en-vi');
});
