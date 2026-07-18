import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';

async function serve(t: test.TestContext, apiOnly: boolean) {
  const { app, closeFrontend } = await createApp({ apiOnly });
  t.after(closeFrontend); // a dev-mode Vite server left open kept the test process alive in CI (no dist-web)
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// With the front end mounted (Vite in dev, the SPA fallback in production) a mistyped API path
// answered 200 with index.html, so callers saw "success" and then a JSON parse error.
test('an unknown /api path answers 404 JSON naming the path, with the front end mounted', async (t) => {
  const base = await serve(t, false);
  for (const [method, p] of [['GET', '/api/rat-core/statu'], ['POST', '/api/rat-core/rnu']] as const) {
    const res = await fetch(`${base}${p}?x=1`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
    });
    assert.equal(res.status, 404, `${method} ${p}`);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    const body = (await res.json()) as { ok: boolean; error: string };
    assert.equal(body.ok, false);
    assert.match(body.error, new RegExp(`${method} ${p.replace(/\//g, '\\/')}`));
  }
  // The SPA itself still loads.
  const page = await fetch(`${base}/`);
  assert.match(page.headers.get('content-type') || '', /text\/html/);
});

test('body errors Express raises itself (charset, encoding) come back as JSON, not an HTML page', async (t) => {
  const base = await serve(t, true);
  const latin = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=latin1' },
    body: '{"query":"x"}',
  });
  assert.equal(latin.status, 415);
  const lb = (await latin.json()) as { error: string };
  assert.match(lb.error, /UTF-8/);

  const enc = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-encoding': 'compress' },
    body: '{"query":"x"}',
  });
  assert.equal(enc.status, 415);
  assert.match(((await enc.json()) as { error: string }).error, /compress/);
});

// A body sent as text/plain or a form was never parsed, so the route answered as if the field were
// missing ("Query is required.", "Prompt is required.") although the caller sent it.
test('a body that is not JSON is refused with 415 saying to send JSON, not "field is required"', async (t) => {
  const base = await serve(t, true);
  const plain = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: '{"query":"what is x","passages":[{"text":"x"}]}',
  });
  assert.equal(plain.status, 415);
  assert.match(((await plain.json()) as { error: string }).error, /Content-Type: application\/json/);

  const form = await fetch(`${base}/api/rat-core/run`, { method: 'POST', body: new URLSearchParams({ prompt: 'hi' }) });
  assert.equal(form.status, 415);

  // No body at all (trim, handoff) is still fine.
  const empty = await fetch(`${base}/api/stub-mode`, { method: 'POST' });
  assert.notEqual(empty.status, 415);
});
