import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { WebSocket } from 'ws';
import { registerDebugTerminalPtyRoutes } from './debugTerminalPtyRoutes.ts';
import { webStateFile } from './env.ts';

function usedTokens(): number {
  try {
    return (JSON.parse(fs.readFileSync(webStateFile('.rat_prepaid_quota.json'), 'utf8')) as { usedTokens: number })
      .usedTokens;
  } catch {
    return 0;
  }
}

// `wakeup` turns in the debug terminal go to Gemini through the server's key, yet the prepaid
// meter never moved for them: the balance showed tokens that had been spent.
test('Gemini turns through the debug terminal proxy are recorded on the prepaid meter', async (t) => {
  const saved = { stub: process.env.RAT_STUB_MODE, key: process.env.GEMINI_API_KEY, hist: process.env.HISTFILE };
  process.env.RAT_STUB_MODE = '0';
  process.env.GEMINI_API_KEY = 'test-key-not-real';
  process.env.HISTFILE = '/dev/null';
  const app = express();
  app.use(express.json());
  const handles = registerDebugTerminalPtyRoutes(app, {
    getAiClient: () =>
      ({
        models: {
          generateContent: async () => ({ text: 'pong', usageMetadata: { totalTokenCount: 2345 } }),
        },
      }) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const detach = handles.attachWebSocket(server);
  let ws: WebSocket | null = null;
  t.after(async () => {
    ws?.close();
    detach();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [k, v] of [['RAT_STUB_MODE', saved.stub], ['GEMINI_API_KEY', saved.key], ['HISTFILE', saved.hist]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { sessionId } = (await (
    await fetch(`${base}/api/debug/terminal/pty/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
  ).json()) as { sessionId: string };
  let out = '';
  ws = new WebSocket(`${base.replace('http', 'ws')}/api/debug/terminal/pty/ws?sessionId=${sessionId}`);
  ws.on('message', (raw) => {
    const f = JSON.parse(raw.toString()) as { t?: string; d?: string };
    if (f.t === 'out' && f.d) out += Buffer.from(f.d, 'base64').toString('utf8');
  });
  await new Promise<void>((resolve, reject) => {
    ws!.once('open', () => resolve());
    ws!.once('error', reject);
  });
  await fetch(`${base}/api/debug/terminal/pty/input`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, data: 'echo "TOK=${RAT_DEV_GEMINI_TOKEN}="\n' }),
  });
  const deadline = Date.now() + 5000;
  let token = '';
  while (Date.now() < deadline && !token) {
    token = /TOK=([a-f0-9]{16,})=/.exec(out)?.[1] ?? '';
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(token, `no token in shell output: ${out.slice(-300)}`);

  const before = usedTokens();
  const res = await fetch(`${base}/api/debug/terminal/gemini-proxy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ prompt: 'ping' }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(usedTokens() - before, 2345);
});
