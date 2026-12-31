import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createRatCoreExecutors } from './ratCoreExecutors.ts';
import { registerRatDiagnosticsChatCliRoutes } from './ratDiagnosticsChatCliRoutes.ts';

// Stop during a Desk turn: rat stores the turn ("cancelled", with what it changed) unless it was still waiting for its
// folder. The page used to treat every stopped turn as never sent and put the prompt back, so sending again ran the
// task twice. Now the server waits for the stopped process and tells the page whether the turn ran.

const ex = createRatCoreExecutors({ bin: 'python3', baseArgs: [], label: 'x' }, true);

// Like rat.desk_turn.main: SIGTERM cancels the turn, which is then stored and reported.
const STOPPABLE = [
  'import json, signal, sys, threading, time',
  'stop = threading.Event()',
  'signal.signal(signal.SIGTERM, lambda *_: stop.set())',
  'print("__RAT_EVENT__" + json.dumps({"type": "progress", "data": {}}), flush=True)',
  'stop.wait(20)',
  'time.sleep(0.3)',
  'print(json.dumps({"ok": True, "outcome": {"end": "cancelled"}}), flush=True)',
].join('\n');

test('stream with settleOnExit: a stopped process still answers with what it printed as it ended', async () => {
  const ctl = new AbortController();
  const r = await ex.runRatCorePythonStream(STOPPABLE, {}, () => ctl.abort(), 20_000, ctl.signal, { settleOnExit: true });
  assert.deepEqual(r.ok && r.data, { ok: true, outcome: { end: 'cancelled' } });
});

test('stream without it still answers at once on abort', async () => {
  const ctl = new AbortController();
  const r = await ex.runRatCorePythonStream(STOPPABLE, {}, () => ctl.abort(), 20_000, ctl.signal);
  assert.equal(r.ok, false);
});

test('turnRan reads rat.desk_turn last line', async () => {
  const { turnRan } = await import('./ratDiagnosticsChatCliRoutes.ts');
  assert.equal(turnRan({ ok: true, data: { ok: true, chatId: 'c', refused: false, outcome: { end: 'cancelled' } } }), true);
  assert.equal(turnRan({ ok: true, data: { ok: true, chatId: 'c', refused: false, cancelled: true } }), false);
  assert.equal(turnRan({ ok: true, data: { ok: false, error: 'boom' } }), null);
  assert.equal(turnRan({ ok: false, reason: 'killed' }), null);
});

async function serve(final: Record<string, unknown> | null) {
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '0';
  const fake = {
    runRatCorePython: async () => ({ ok: true, data: { ok: true } }),
    runRatCorePythonStream: async (
      _s: unknown,
      _p: unknown,
      onEvent: (e: Record<string, unknown>) => void,
      _t: number,
      signal: AbortSignal,
      opts: { settleOnExit?: boolean } = {}
    ) => {
      onEvent({ type: 'chat_id', data: { chatId: 'c1' } });
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      if (!opts.settleOnExit) return { ok: false, reason: 'Request cancelled by client' };
      await new Promise((resolve) => setTimeout(resolve, 300)); // the process stores the turn and ends
      return final ? { ok: true, data: final } : { ok: false, reason: 'killed' };
    },
  } as unknown as ReturnType<typeof createRatCoreExecutors>;
  const app = express();
  app.use(express.json());
  registerRatDiagnosticsChatCliRoutes(app, fake);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = () =>
    new Promise<void>((resolve) => {
      if (saved === undefined) delete process.env.RAT_STUB_MODE;
      else process.env.RAT_STUB_MODE = saved;
      server.close(() => resolve());
    });
  return { base, close };
}

async function stopAndAsk(base: string, turnKey: string) {
  const ctl = new AbortController();
  const res = await fetch(`${base}/api/rat/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: 'p', chatId: 'c1', prompt: 'add a line', turnKey }),
    signal: ctl.signal,
  });
  const reader = res.body!.getReader();
  await reader.read(); // the turn has started
  ctl.abort();
  await reader.read().catch(() => null);
  const asked = await fetch(`${base}/api/rat/turn/settled`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ turnKey }),
  });
  if (asked.status !== 200) return { status: asked.status };
  return (await asked.json()) as { ok: boolean; ran: boolean | null };
}

test('after Stop the page learns that the turn ran and is stored', async (t) => {
  const { base, close } = await serve({ ok: true, chatId: 'c1', refused: false, outcome: { end: 'cancelled' } });
  t.after(close);
  assert.deepEqual(await stopAndAsk(base, 'turn_0123456789ab'), { ok: true, ran: true });
});

test('after Stop the page learns that a turn stopped while it waited never ran', async (t) => {
  const { base, close } = await serve({ ok: true, chatId: 'c1', refused: false, cancelled: true });
  t.after(close);
  assert.deepEqual(await stopAndAsk(base, 'turn_aaaaaaaaaaaa'), { ok: true, ran: false });
});

test('a turn whose end is unknown, or a key the server never saw, answers null', async (t) => {
  const { base, close } = await serve(null);
  t.after(close);
  assert.deepEqual(await stopAndAsk(base, 'turn_bbbbbbbbbbbb'), { ok: true, ran: null });
  const r = await fetch(`${base}/api/rat/turn/settled`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ turnKey: 'turn_neverstarted' }),
  });
  assert.deepEqual(await r.json(), { ok: true, ran: null });
  const bad = await fetch(`${base}/api/rat/turn/settled`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ turnKey: '../x' }),
  });
  assert.equal(bad.status, 400);
});
