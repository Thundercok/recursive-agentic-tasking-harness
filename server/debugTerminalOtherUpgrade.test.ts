import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { WebSocket } from 'ws';
import { registerDebugTerminalPtyRoutes } from './debugTerminalPtyRoutes.ts';

// In dev the debug terminal is the only WebSocket endpoint. An upgrade to any other path (a stale
// HMR client, a mistyped URL) was left unanswered, so the client hung until its own timeout.
test('a WebSocket upgrade to a path nothing serves is answered 404, not left hanging', async (t) => {
  const app = express();
  const { attachWebSocket } = registerDebugTerminalPtyRoutes(app);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const detach = attachWebSocket(server);
  t.after(async () => {
    detach();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/some/other/socket`);
  const status = await new Promise<number | string>((resolve) => {
    const timer = setTimeout(() => resolve('no answer after 3 s'), 3000);
    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      resolve(res.statusCode ?? 0);
    });
    ws.on('error', () => {
      clearTimeout(timer);
      resolve('socket error');
    });
  });
  ws.terminate();
  assert.equal(status, 404);
});
