import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// The Desk says images may be up to 10 MB, but base64 makes a 9.5 MiB picture about 13.3 MB of JSON,
// and the app-wide 12 MB body limit refused it first with "exceeds the 12 MB limit".
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-upload-limit-'));
process.env.RAT_STATE_DIR = stateDir;

function png(bytes: number): string {
  const buf = Buffer.alloc(bytes, 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'latin1');
  buf.writeUInt32BE(64, 16);
  buf.writeUInt32BE(64, 20);
  return buf.toString('base64');
}

async function serve(t: test.TestContext) {
  const { createApp } = await import('../server.ts');
  const { app } = await createApp({ apiOnly: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('an image up to the advertised 10 MB is accepted; a larger one gets the route\'s own message', async (t) => {
  const base = await serve(t);
  const post = (b64: string, route = '/api/rat/images') =>
    fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dataUrl: `data:image/png;base64,${b64}`, filename: 'big.png' }),
    });

  const near = await post(png(Math.floor(9.5 * 1024 * 1024)));
  const nearBody = (await near.json()) as { ok?: boolean; error?: string; path?: string };
  assert.equal(near.status, 200, JSON.stringify(nearBody));
  assert.equal(nearBody.ok, true);
  assert.ok(nearBody.path && nearBody.path.startsWith(fs.realpathSync(stateDir)), nearBody.path);

  const exact = await post(png(10 * 1024 * 1024));
  assert.equal(exact.status, 200, JSON.stringify(await exact.clone().json()));

  const over = await post(png(11 * 1024 * 1024));
  assert.equal(over.status, 413);
  assert.match(((await over.json()) as { error: string }).error, /max 10 MB/);

  // Far past any upload: still the route's words, never "12 MB".
  const huge = await post('A'.repeat(30_000_000));
  assert.equal(huge.status, 413);
  assert.match(((await huge.json()) as { error: string }).error, /max 10 MB/);

  const file = await fetch(`${base}/api/rat/files`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dataUrl: `data:application/pdf;base64,${'A'.repeat(20_000_000)}`, filename: 'big.pdf' }),
  });
  assert.equal(file.status, 413);
  assert.match(((await file.json()) as { error: string }).error, /max 8 MB/);

  // Other routes keep the 12 MB limit.
  const other = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'A'.repeat(13_000_000) }),
  });
  assert.equal(other.status, 413);
  assert.match(((await other.json()) as { error: string }).error, /12 MB/);
});
