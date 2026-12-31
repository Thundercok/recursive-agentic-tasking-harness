import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// After Stop, rat has stored the turn ("cancelled", with what it changed) unless it never started. The page put the
// prompt back in the box every time, so sending it again ran the task twice.

test('a stopped turn asks the server, by the key it sent, whether the turn ran', async (t) => {
  const { startRepoTurn, stopRepoTurns, STOPPED } = await import('./useRepoTurns');
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    if (url === '/api/rat/turn/settled') {
      return new Response(JSON.stringify({ ok: true, ran: true }), { status: 200 });
    }
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: route\ndata: {"agent":"claude"}\n\n'));
        signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }) as typeof globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });

  const running = startRepoTurn({ project: 'p', chatId: 'c-stop9', prompt: 'add a line' }, () => {});
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(stopRepoTurns('c-stop9'), true);
  const done = await running;
  assert.equal(done.error, STOPPED);
  assert.deepEqual(done.stopped, { ran: true });
  assert.deepEqual(calls.map((c) => c.url), ['/api/rat/turn', '/api/rat/turn/settled']);
  assert.match(String(calls[0].body.turnKey), /^turn_[0-9a-f]{16}$/);
  assert.equal(calls[1].body.turnKey, calls[0].body.turnKey);
});

test('the page gives the prompt back after Stop only when the turn is not in the chat', () => {
  const app = fs.readFileSync(path.join(import.meta.dirname, '..', 'App.tsx'), 'utf8');
  const stopped = app.indexOf('if (done.stopped) {');
  const giveBack = app.indexOf('if (!done.saved || done.refused) setUndelivered(');
  assert.ok(stopped > 0 && stopped < giveBack, 'a stopped turn is checked before its prompt goes back');
  const block = app.slice(stopped, giveBack);
  assert.match(block, /stoppedTurnStored\(ran, lastAsked, request\.prompt\)/);
  assert.match(block, /await refreshLineData\(\);\s*settleCopy\(done\.text\);[\s\S]*return;/, 'the chat is read again and shows the stored turn');
  assert.doesNotMatch(block, /setUndelivered/);
});
