import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { WebSocket } from 'ws';
import { registerDebugTerminalPtyRoutes } from './debugTerminalPtyRoutes.ts';

const lanAddress = Object.values(os.networkInterfaces())
  .flat()
  .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

// A dev desk opened to the network (HOST=0.0.0.0 plus RAT_ALLOWED_HOSTS, to try it from a phone)
// let any machine there start the debug terminal: a shell with no login.
test('the debug terminal answers only requests from this machine', { skip: !lanAddress && 'no non-loopback address' }, async (t) => {
  const app = express();
  app.use(express.json());
  const { attachWebSocket } = registerDebugTerminalPtyRoutes(app);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '0.0.0.0', () => resolve(s));
  });
  const detach = attachWebSocket(server);
  t.after(async () => {
    detach();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as AddressInfo).port;

  const remote = await fetch(`http://${lanAddress}:${port}/api/debug/terminal/pty/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(remote.status, 403);
  assert.match(((await remote.json()) as { error: string }).error, /this machine/i);

  const ws = new WebSocket(`ws://${lanAddress}:${port}/api/debug/terminal/pty/ws?sessionId=${'a'.repeat(32)}`);
  const status = await new Promise<number>((resolve) => {
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('error', () => resolve(-1));
  });
  assert.equal(status, 403);

  const local = await fetch(`http://127.0.0.1:${port}/api/debug/terminal/pty/capabilities`);
  assert.equal(local.status, 200);
});
