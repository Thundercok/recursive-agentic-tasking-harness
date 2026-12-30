import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { registerRatCoreDiagnosticsRoutes } from './ratCoreDiagnosticsRoutes.ts';
import { createRatCoreExecutors } from './ratCoreExecutors.ts';

test('/api/rat/repo-graph: a read that failed is an error, not a folder without files', async (t) => {
  const app = express();
  registerRatCoreDiagnosticsRoutes(app, createRatCoreExecutors({ bin: '/nowhere/python', baseArgs: [], label: 'test' }, true));
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/repo-graph?project=any`);
  assert.equal(res.status, 502);
  const body = (await res.json()) as { available: boolean; reason?: string };
  assert.equal(body.available, false);
  assert.ok(body.reason);
});
