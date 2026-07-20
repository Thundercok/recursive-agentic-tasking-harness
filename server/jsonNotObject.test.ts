import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';

// A body that is valid JSON but not an object ("hello", null, 42) was answered "Invalid JSON request
// body", which sends a caller looking for a syntax error that is not there.
test('valid JSON that is not an object is refused as such, not as invalid JSON', async (t) => {
  const { app, closeFrontend } = await createApp({ apiOnly: true });
  t.after(closeFrontend);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/translate`;
  for (const body of ['"hello"', 'null', '42']) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    assert.equal(res.status, 400, body);
    const { error } = (await res.json()) as { error: string };
    assert.match(error, /must be a JSON object/, body);
  }
  const broken = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text": ' });
  assert.match(((await broken.json()) as { error: string }).error, /Invalid JSON/);
});
