import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { ROOT_DIR } from './env.ts';
import { createApp } from '../server.ts';

// The app serves the built Desk compressed (its JS was 889 KiB raw, ~270 KiB as gzip). Needs `bun run build`.
const dist = path.join(ROOT_DIR, 'dist-web');
const indexJs = fs.existsSync(path.join(dist, 'assets'))
  ? fs.readdirSync(path.join(dist, 'assets')).find((f) => /^index-.*\.js$/.test(f))
  : undefined;

test('the production app sends the built Desk JS compressed when the browser accepts it', { skip: !indexJs && 'no dist-web build' }, async (t) => {
  const { app, closeFrontend } = await createApp({ forceProduction: true });
  t.after(closeFrontend);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  const raw = fs.statSync(path.join(dist, 'assets', indexJs!)).size;
  const fetchRaw = (enc: string) =>
    new Promise<{ encoding?: string; bytes: number }>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path: `/assets/${indexJs}`, headers: { 'accept-encoding': enc } }, (res) => {
          let bytes = 0;
          res.on('data', (c: Buffer) => (bytes += c.length));
          res.on('end', () => resolve({ encoding: res.headers['content-encoding'], bytes }));
        })
        .on('error', reject);
    });
  const gz = await fetchRaw('gzip');
  assert.equal(gz.encoding, 'gzip');
  assert.ok(gz.bytes < raw / 2, `${gz.bytes} of ${raw}`);
  const br = await fetchRaw('gzip, deflate, br');
  assert.equal(br.encoding, 'br');
  const none = await fetchRaw('identity');
  assert.equal(none.encoding, undefined);
  assert.equal(none.bytes, raw);
});
