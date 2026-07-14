import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createApp } from '../server.ts';

test('Dev WebSocket PTY reports input over 8 KB instead of dropping it silently', async (t) => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevHistfile = process.env.HISTFILE;
  process.env.NODE_ENV = 'development';
  process.env.HISTFILE = '/dev/null';
  t.after(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevHistfile === undefined) delete process.env.HISTFILE;
    else process.env.HISTFILE = prevHistfile;
  });

  const { app, attachDebugWebSocket } = await createApp({ apiOnly: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const detachWs = attachDebugWebSocket!(server);
  t.after(async () => {
    detachWs();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const { port } = server.address() as AddressInfo;

  const startRes = await fetch(`http://127.0.0.1:${port}/api/debug/terminal/pty/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cols: 100, rows: 28 }),
  });
  const started = (await startRes.json()) as { ok: boolean; sessionId: string };
  assert.equal(started.ok, true);

  const errors: string[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/debug/terminal/pty/ws?sessionId=${started.sessionId}`);
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as { t?: string; message?: string };
    if (msg.t === 'error' && msg.message) errors.push(msg.message);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.send(JSON.stringify({ t: 'in', d: `: ${'x'.repeat(9000)}\r` }));
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && errors.length === 0) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(errors.length, 1);
    assert.match(errors[0], /8 KB/);
  } finally {
    ws.close();
    await fetch(`http://127.0.0.1:${port}/api/debug/terminal/pty/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: started.sessionId }),
    });
  }
});
