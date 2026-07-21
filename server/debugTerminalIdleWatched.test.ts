import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { WebSocket } from 'ws';
import { registerDebugTerminalPtyRoutes } from './debugTerminalPtyRoutes.ts';

// A shell with a terminal open on it was closed as "idle" when its command printed nothing for
// the idle limit (a quiet build, `sleep`), though someone was watching it.
test('the idle reaper leaves a shell that has a terminal attached, and closes it once nobody watches', async (t) => {
  const prevHistfile = process.env.HISTFILE;
  process.env.HISTFILE = '/dev/null';
  t.after(() => {
    if (prevHistfile === undefined) delete process.env.HISTFILE;
    else process.env.HISTFILE = prevHistfile;
  });
  const app = express();
  app.use(express.json());
  const handles = registerDebugTerminalPtyRoutes(app, { idleTimeoutMs: 400, reapEveryMs: 100 });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const detach = handles.attachWebSocket(server);
  t.after(async () => {
    detach();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const { port } = server.address() as AddressInfo;
  const started = (await (
    await fetch(`http://127.0.0.1:${port}/api/debug/terminal/pty/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
  ).json()) as { sessionId: string };
  const frames: Array<{ t?: string; message?: string }> = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/debug/terminal/pty/ws?sessionId=${started.sessionId}`);
  ws.on('message', (raw) => frames.push(JSON.parse(raw.toString())));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(!frames.some((f) => f.t === 'exit' || f.t === 'error'), JSON.stringify(frames.filter((f) => f.t !== 'out')));
  ws.close();
  const deadline = Date.now() + 3000;
  let alive = true;
  while (Date.now() < deadline && alive) {
    await new Promise((r) => setTimeout(r, 100));
    const r = await fetch(`http://127.0.0.1:${port}/api/debug/terminal/pty/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: started.sessionId, data: '' }),
    });
    alive = r.status < 400;
  }
  assert.equal(alive, false, 'the shell was not closed once nobody watched it');
});
