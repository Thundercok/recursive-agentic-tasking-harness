import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerLocalStoreRoutes } from './localStore.ts';
import { createRatCoreExecutors } from './ratCoreExecutors.ts';

function runlogRow(tokens: number, timestamp: string): string {
  return JSON.stringify({
    task_id: `t-${tokens}`,
    agent: 'claude',
    version: 'x',
    budget: {},
    tokens,
    seconds: 1,
    verdict: 'accepted',
    raw_log_paths: [],
    timestamp,
  });
}

test('"Reset usage" zeroes the prepaid meter, then counts only rat runs logged after the reset', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-prepaid-'));
  const prevState = process.env.RAT_STATE_DIR;
  process.env.RAT_STATE_DIR = dir;
  const runlog = path.join(dir, 'runlog.jsonl');
  fs.writeFileSync(runlog, `${runlogRow(180000, '2020-01-01T00:00:00+00:00')}\n`);

  const ex = createRatCoreExecutors({ bin: 'python3', baseArgs: [], label: 'python3' }, true);
  const app = express();
  app.use(express.json());
  registerLocalStoreRoutes(app, {
    hasRatCore: true,
    runRatCorePython: ex.runRatCorePython,
    prepaidQuotaFile: path.join(dir, 'quota.json'),
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevState === undefined) delete process.env.RAT_STATE_DIR;
    else process.env.RAT_STATE_DIR = prevState;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  type Quota = { usedTokens: number; usagePct: number; breakdown: { agent: number } };

  const before = (await (await fetch(`${base}/api/quota/prepaid`)).json()) as Quota;
  assert.equal(before.usedTokens, 180000, 'all-time run log counts before any reset');

  const reset = (await (
    await fetch(`${base}/api/quota/prepaid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resetUsage: true }),
    })
  ).json()) as Quota;
  assert.equal(reset.usedTokens, 0);
  assert.equal(reset.breakdown.agent, 0);
  assert.equal(reset.usagePct, 0);

  fs.appendFileSync(runlog, `${runlogRow(500, new Date(Date.now() + 1000).toISOString())}\n`);
  const after = (await (await fetch(`${base}/api/quota/prepaid`)).json()) as Quota;
  assert.equal(after.usedTokens, 500);
  assert.equal(after.breakdown.agent, 500);
});
