import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerRatAgentRoutes } from './ratAgentRoutes.ts';

test('GET /api/rat/agents requires a project', async () => {
  const app = express();
  app.use(express.json());
  registerRatAgentRoutes(app, {
    runRatCorePython: async () => ({ ok: true, data: { available: true, agents: [] } }),
  } as never);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const missing = await fetch(`http://127.0.0.1:${port}/api/rat/agents`);
    assert.equal(missing.status, 400);
    const ok = await fetch(`http://127.0.0.1:${port}/api/rat/agents?project=app`);
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { available?: boolean };
    assert.equal(body.available, true);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
