import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { WebSocket } from 'ws';
import { registerDebugTerminalPtyRoutes } from './debugTerminalPtyRoutes.ts';

const posix = process.platform !== 'win32';

/** This process's own pty bridge children (never anyone else's). */
function ownBridgePids(): number[] {
  try {
    return execFileSync('pgrep', ['-P', String(process.pid), '-f', 'ptyBridge.py'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

// When the bridge process died (OOM kill, crash) and input arrived before its exit was noticed,
// the write to its stdin failed with EPIPE, an 'error' nobody listened to, and the whole server exited.
test('a dead terminal bridge does not take the server down with EPIPE', { skip: !posix, timeout: 60_000 }, async (t) => {
  const app = express();
  app.use(express.json());
  const { attachWebSocket } = registerDebugTerminalPtyRoutes(app);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const detach = attachWebSocket(server);
  t.after(async () => {
    detach();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;

  for (let round = 0; round < 4; round += 1) {
    const start = (await fetch(`http://${base}/api/debug/terminal/pty/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).then((r) => r.json())) as { ok: boolean; sessionId: string };
    if (!start.ok) {
      t.skip('no python pty here');
      return;
    }
    const ws = new WebSocket(`ws://${base}/api/debug/terminal/pty/ws?sessionId=${start.sessionId}`);
    await new Promise((r) => ws.once('message', r));
    for (const pid of ownBridgePids()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    for (let i = 0; i < 2000; i += 1) ws.send(JSON.stringify({ t: 'in', d: 'echo hi\n' }));
    await new Promise((r) => setTimeout(r, 250));
    ws.close();
  }

  const caps = await fetch(`http://${base}/api/debug/terminal/pty/capabilities`).then((r) => r.json());
  assert.equal((caps as { ok: boolean }).ok, true);
});
