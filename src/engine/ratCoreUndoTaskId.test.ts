import test from 'node:test';
import assert from 'node:assert/strict';
import { requestUndoPatch } from './ratCoreBridge.ts';

test('requestUndoPatch sends the run task id so the server undoes that run, not a newer one with a similar diff', async (t) => {
  const bodies: Array<Record<string, unknown>> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ok: true, applied: false, message: 'clean' }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });

  const res = await requestUndoPatch('diff --git a/a.py b/a.py\n', false, 'run-winner');
  assert.equal(res.ok, true);
  assert.equal(bodies[0].taskId, 'run-winner');
  assert.equal(bodies[0].apply, false);
});
