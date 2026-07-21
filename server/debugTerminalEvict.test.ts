import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createApp } from '../server.ts';

// Opening a third terminal ends the oldest shell (two run at once). That shell just showed
// "[Process completed (exit 0)]", as if it had finished, with no word that it was closed.
test('a shell closed to make room for a new terminal says why', async (t) => {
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
  const start = async () =>
    ((await (
      await fetch(`http://127.0.0.1:${port}/api/debug/terminal/pty/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
    ).json()) as { sessionId: string; closedSessionId?: string });

  const first = await start();
  const frames: Array<{ t?: string; message?: string }> = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/debug/terminal/pty/ws?sessionId=${first.sessionId}`);
  ws.on('message', (raw) => frames.push(JSON.parse(raw.toString())));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  await start();
  const third = await start();
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !frames.some((f) => f.t === 'exit')) await new Promise((r) => setTimeout(r, 40));
  ws.close();
  assert.ok(frames.some((f) => f.t === 'exit'), 'first shell did not end');
  assert.ok(
    frames.some((f) => f.t === 'error' && /two|2/.test(f.message ?? '') && /terminal/.test(f.message ?? '')),
    JSON.stringify(frames.filter((f) => f.t !== 'out'))
  );
  assert.equal(third.closedSessionId, first.sessionId);
});
