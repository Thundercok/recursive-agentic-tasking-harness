import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { NextAction } from '../engine/nextAction';

/** A server that starts the turn and then says nothing until the page stops listening. */
function hangingTurnServer(seen: string[]): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(String(input));
    // After Stop the page asks whether the turn ran (it never started here)
    if (String(input) === '/api/rat/turn/settled') return new Response('{"ok":true,"ran":false}', { status: 200 });
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: route\ndata: {"agent":"claude"}\n\n'));
        signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }) as typeof globalThis.fetch;
}

test('the next-action fix can be stopped, and the page knows it runs', async (t) => {
  const { runFix } = await import('./useNextAction');
  const { STOPPED, stopRepoTurns, turnsUnderWay } = await import('./useRepoTurns');
  const seen: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = hangingTurnServer(seen);
  t.after(() => {
    globalThis.fetch = realFetch;
  });

  const todo = {
    key: 'fix:c-fix1',
    kind: 'fix',
    repo: 'proj',
    folder: '/w/proj',
    chatId: 'c-fix1',
    prompt: 'Make the test green',
  } as Extract<NextAction, { kind: 'fix' }>;
  const running = runFix(todo);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seen, ['/api/rat/turn']);
  assert.equal(turnsUnderWay(), 1, 'the leave-page warning counts it');
  assert.equal(stopRepoTurns('c-fix1'), true, 'Stop finds it');
  const done = await running;
  assert.deepEqual(done, { ok: false, message: STOPPED });
  assert.equal(turnsUnderWay(), 0);
  assert.equal(stopRepoTurns('c-fix1'), false);
});

test('useNextAction starts no turn of its own beside the tracked one', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, 'useNextAction.ts'), 'utf8');
  assert.doesNotMatch(src, /post\('\/api\/rat\/turn'/);
  assert.match(src, /startRepoTurn\(/);
});
