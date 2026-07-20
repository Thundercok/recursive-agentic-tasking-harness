import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerLocalStoreRoutes } from './localStore.ts';
import { registerDietRoutes } from './dietStore.ts';
import { webStateFile } from './env.ts';

// A settings change that could not be written (read-only checkout, full disk, a folder in the way)
// answered 200 with the old values, so the change looked accepted and was silently gone.

async function serve(t: { after: (fn: () => Promise<void>) => void }, quotaFile: string) {
  const app = express();
  app.use(express.json());
  const deps = { hasRatCore: false, runRatCorePython: (async () => ({ ok: false, reason: 'unused' })) as never, prepaidQuotaFile: quotaFile };
  registerLocalStoreRoutes(app, deps);
  registerDietRoutes(app, deps);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (p: string, body: unknown) =>
    fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

test('a prepaid quota change that cannot be saved is reported, not answered with the old values', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-quota-ro-'));
  const blocker = path.join(dir, 'not-a-dir');
  fs.writeFileSync(blocker, 'x');
  const post = await serve(t, path.join(blocker, 'quota.json'));
  const res = await post('/api/quota/prepaid', { balanceTokens: 900_000 });
  const body = (await res.json()) as { ok: boolean; error?: string };
  assert.equal(res.status, 500);
  assert.equal(body.ok, false);
  assert.match(body.error ?? '', /not saved/i);
});

test('a token diet setting that cannot be saved is reported, not answered as if unchanged', async (t) => {
  const dietFile = webStateFile('.rat_diet_stats.json');
  fs.rmSync(dietFile, { recursive: true, force: true });
  fs.mkdirSync(dietFile); // a folder where the file should be: every write fails
  t.after(() => fs.rmSync(dietFile, { recursive: true, force: true }));
  const post = await serve(t, path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rat-quota-')), 'q.json'));
  const res = await post('/api/diet/settings', { dietPaused: true });
  const body = (await res.json()) as { ok: boolean; error?: string };
  assert.equal(res.status, 500);
  assert.equal(body.ok, false);
  assert.match(body.error ?? '', /not saved/i);
});
