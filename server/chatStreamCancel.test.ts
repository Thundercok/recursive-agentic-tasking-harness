import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerChatStreamRoute } from './chatStreamRoute.ts';

test('chat stream rat-core fallback (no Gemini key) is cancelled when the client goes away', async (t) => {
  const saved = { gemini: process.env.GEMINI_API_KEY, api: process.env.API_KEY, stub: process.env.RAT_STUB_MODE };
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  process.env.RAT_STUB_MODE = '0';
  t.after(() => {
    for (const [k, v] of [['GEMINI_API_KEY', saved.gemini], ['API_KEY', saved.api], ['RAT_STUB_MODE', saved.stub]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  let seenSignal: AbortSignal | undefined;
  let started!: () => void;
  const runStarted = new Promise<void>((r) => (started = r));
  let cancelled!: () => void;
  const runCancelled = new Promise<void>((r) => (cancelled = r));

  const app = express();
  app.use(express.json());
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: true,
    // Stands in for a long rat run: it only ends when its signal aborts.
    runRatCorePython: (async (_script: string, _stdin: unknown, _timeout?: number, signal?: AbortSignal) => {
      seenSignal = signal;
      started();
      await new Promise<void>((resolve) => {
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      cancelled();
      return { ok: false, reason: 'Request cancelled by client' };
    }) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;

  const ac = new AbortController();
  const pending = fetch(`http://127.0.0.1:${port}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'hello', project: 'p' }),
    signal: ac.signal,
  }).catch(() => undefined);
  await runStarted;
  ac.abort();
  await pending;

  assert.ok(seenSignal, 'the rat-core fallback must be given an AbortSignal');
  const outcome = await Promise.race([
    runCancelled.then(() => 'cancelled'),
    new Promise((r) => setTimeout(() => r('still running'), 3000)),
  ]);
  assert.equal(outcome, 'cancelled');
});
