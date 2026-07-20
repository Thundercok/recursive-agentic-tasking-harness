import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerLocalStoreRoutes } from './localStore.ts';
import { registerDietRoutes } from './dietStore.ts';

async function serve(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-settings-'));
  const quotaFile = path.join(dir, 'quota.json');
  const deps = {
    hasRatCore: false,
    runRatCorePython: (async () => ({ ok: false, reason: 'unused' })) as never,
    prepaidQuotaFile: quotaFile,
  };
  const app = express();
  app.use(express.json());
  registerLocalStoreRoutes(app, deps);
  registerDietRoutes(app, deps);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (p: string, body: unknown) =>
    fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { post, quotaFile };
}

// Wrong types and out-of-range values were dropped or clamped without a word, and the reply
// was 200 with the old (or a different) balance, so the caller believed the change was made.
test('/api/quota/prepaid refuses a balance or top-up it would otherwise ignore or change', async (t) => {
  const { post, quotaFile } = await serve(t);
  for (const body of [
    { balanceTokens: '500000' },
    { balanceTokens: 5000 },
    { balanceTokens: 90_000_000 },
    { topUpTokens: -100 },
    { topUpTokens: 'lots' },
    { resetUsage: 'yes' },
  ]) {
    const res = await post('/api/quota/prepaid', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    const err = ((await res.json()) as { error: string }).error;
    assert.match(err, new RegExp(Object.keys(body)[0]));
  }
  assert.equal(fs.existsSync(quotaFile), false, 'a refused request must not write the meter');

  const ok = await post('/api/quota/prepaid', { balanceTokens: 500_000 });
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { balanceTokens: number }).balanceTokens, 500_000);
});

test('/api/diet/settings refuses a pause flag that is not a boolean', async (t) => {
  const { post } = await serve(t);
  for (const body of [{ dietPaused: 'yes' }, { dietPaused: 1 }, { resetStats: 'true' }]) {
    const res = await post('/api/diet/settings', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(((await res.json()) as { error: string }).error, new RegExp(Object.keys(body)[0]));
  }
  const ok = await post('/api/diet/settings', { dietPaused: false });
  assert.equal(ok.status, 200);
});

// A prepaid meter file that could not be parsed (a write cut off by a crash) was treated as a fresh
// meter and overwritten on the next save: the whole usage history went, with nothing kept.
test('an unreadable prepaid meter file is kept aside before it is replaced', async (t) => {
  const { post, quotaFile } = await serve(t);
  fs.writeFileSync(quotaFile, '{"balanceTokens": 900000, "usedTokens": 412');
  const res = await post('/api/quota/prepaid', { topUpTokens: 100_000 });
  assert.equal(res.status, 200);
  const dir = path.dirname(quotaFile);
  const kept = fs.readdirSync(dir).filter((f) => f.startsWith(`${path.basename(quotaFile)}.unreadable-`));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), '{"balanceTokens": 900000, "usedTokens": 412');
});

// A top-up past the 50,000,000 ceiling was cut to the ceiling and answered 200, as if all of it was added.
test('/api/quota/prepaid refuses a top-up that would pass the balance ceiling instead of cutting it', async (t) => {
  const { post } = await serve(t);
  const set = await post('/api/quota/prepaid', { balanceTokens: 49_990_000 });
  assert.equal(set.status, 200);
  const res = await post('/api/quota/prepaid', { topUpTokens: 100_000 });
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as { error: string }).error, /50000000/);
  const fits = await post('/api/quota/prepaid', { topUpTokens: 10_000 });
  assert.equal(((await fits.json()) as { balanceTokens: number }).balanceTokens, 50_000_000);
});
