import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerLocalStoreRoutes } from './localStore.ts';

// The prepaid meter adds rat's run-log tokens. When rat could not be asked (slow start, broken venv) those
// tokens were counted as 0 without a word, and the meter dropped as if the usage had never happened.
test('the prepaid meter says when rat run-log usage could not be read', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-meter-'));
  const app = express();
  app.use(express.json());
  registerLocalStoreRoutes(app, {
    hasRatCore: true,
    runRatCorePython: (async () => ({ ok: false, reason: 'rat timed out after 3.5 s and was stopped.' })) as never,
    prepaidQuotaFile: path.join(dir, 'quota.json'),
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const body = (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/quota/prepaid`)).json()) as {
    ok: boolean;
    runlogError?: string;
  };
  assert.equal(body.ok, true);
  assert.match(body.runlogError ?? '', /timed out/);
});
