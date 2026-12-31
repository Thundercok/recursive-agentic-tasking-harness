import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { ROOT_DIR } from './env.ts';
import { createApp } from '../server.ts';

// The production app: the built Desk's hashed JS goes out as its build-time br copy with a one-year immutable cache,
// while index.html and sw.js stay no-cache. Needs `bun run build`.
const dist = path.join(ROOT_DIR, 'dist-web');
const indexJs = fs.existsSync(path.join(dist, 'assets'))
  ? fs.readdirSync(path.join(dist, 'assets')).find((f) => /^index-.*\.js$/.test(f))
  : undefined;
// A dist-web built before the precompress step has no .br copies: that is an old build, not a failure.
const built = indexJs !== undefined && fs.existsSync(path.join(dist, 'assets', `${indexJs}.br`));

test('the production app sends hashed assets precompressed and immutable, and index.html and sw.js no-cache', { skip: !built && 'no dist-web build with precompressed copies (run bun run build)' }, async (t) => {
  const { app, closeFrontend } = await createApp({ forceProduction: true });
  t.after(closeFrontend);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  const get = (p: string) =>
    new Promise<{ headers: http.IncomingHttpHeaders; bytes: Buffer }>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path: p, headers: { 'accept-encoding': 'gzip, deflate, br' } }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ headers: res.headers, bytes: Buffer.concat(chunks) }));
        })
        .on('error', reject);
    });
  const js = await get(`/assets/${indexJs}`);
  assert.equal(js.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(js.headers['content-encoding'], 'br');
  assert.deepEqual(js.bytes, fs.readFileSync(path.join(dist, 'assets', `${indexJs}.br`)), 'the build-time copy');
  for (const p of ['/', '/index.html', '/sw.js']) {
    assert.equal((await get(p)).headers['cache-control'], 'no-store, no-cache, must-revalidate', p);
  }
});
