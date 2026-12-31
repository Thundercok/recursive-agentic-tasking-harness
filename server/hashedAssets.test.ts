import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { compression } from './compression.ts';
import { hashedAssets, IMMUTABLE_CACHE, isHashedAsset, precompressAssets } from './hashedAssets.ts';

type Got = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

async function serve(t: test.TestContext, dist: string) {
  const app = express();
  app.use(compression());
  app.use(hashedAssets(dist));
  app.use(express.static(dist));
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  return (p: string, headers: Record<string, string> = {}, method = 'GET') =>
    new Promise<Got>((resolve, reject) => {
      http
        .request({ host: '127.0.0.1', port, path: p, headers, method }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        })
        .on('error', reject)
        .end();
    });
}

function makeDist(): { dist: string; js: Buffer; css: Buffer } {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-hashed-'));
  fs.mkdirSync(path.join(dist, 'assets'));
  const js = Buffer.from(Array.from({ length: 400 }, (_, i) => `export const v${i} = "value number ${i}";\n`).join(''));
  const css = Buffer.from(Array.from({ length: 200 }, (_, i) => `.c${i}{color:#${(i * 9973).toString(16).padStart(6, '0').slice(0, 6)}}\n`).join(''));
  fs.writeFileSync(path.join(dist, 'assets', 'index-B4Y6ew2_.js'), js);
  fs.writeFileSync(path.join(dist, 'assets', 'index-C6_ytJy8.css'), css);
  fs.writeFileSync(path.join(dist, 'assets', 'tiny-DN1TCW_I.js'), 'export{}');
  fs.writeFileSync(path.join(dist, 'assets', 'plain.js'), js);
  return { dist, js, css };
}

test('hashed names: only files directly in assets/ whose name ends in -<8-char hash>.<ext>', () => {
  const a = path.join('/d', 'assets');
  assert.equal(isHashedAsset(a, path.join(a, 'index-B4Y6ew2_.js')), true);
  assert.equal(isHashedAsset(a, path.join(a, 'vendor-icons-r-6-SwkX.js')), true);
  assert.equal(isHashedAsset(a, path.join(a, 'plain.js')), false);
  assert.equal(isHashedAsset(a, path.join(a, 'aistudio', 'shot-abcdefgh.png')), false);
  assert.equal(isHashedAsset('/d', '/d/workbox-9c191d2f.js'), true); // the caller passes the assets folder
});

test('precompressAssets writes br and gzip copies of the hashed text files only, and they decode to the file', async () => {
  const { dist, js, css } = makeDist();
  const names = fs.readdirSync(path.join(dist, 'assets')).map((n) => `assets/${n}`);
  const t = await precompressAssets(dist, names);
  assert.equal(t.files, 2);
  const a = (n: string) => path.join(dist, 'assets', n);
  assert.deepEqual(zlib.brotliDecompressSync(fs.readFileSync(a('index-B4Y6ew2_.js.br'))), js);
  assert.deepEqual(zlib.gunzipSync(fs.readFileSync(a('index-B4Y6ew2_.js.gz'))), js);
  assert.deepEqual(zlib.brotliDecompressSync(fs.readFileSync(a('index-C6_ytJy8.css.br'))), css);
  assert.equal(fs.existsSync(a('tiny-DN1TCW_I.js.br')), false, 'under the 1 KiB floor');
  assert.equal(fs.existsSync(a('plain.js.br')), false, 'not hashed');
});

test('a hashed file goes out as its precompressed copy, by Accept-Encoding, cached for a year', async (t) => {
  const { dist, js } = makeDist();
  await precompressAssets(dist, fs.readdirSync(path.join(dist, 'assets')).map((n) => `assets/${n}`));
  const get = await serve(t, dist);
  const brFile = fs.readFileSync(path.join(dist, 'assets', 'index-B4Y6ew2_.js.br'));

  const br = await get('/assets/index-B4Y6ew2_.js', { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(br.status, 200);
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(br.headers['cache-control'], IMMUTABLE_CACHE);
  assert.equal(br.headers['vary'], 'Accept-Encoding');
  assert.match(String(br.headers['content-type']), /^text\/javascript/);
  assert.deepEqual(br.body, brFile, 'the build-time copy itself, not a fresh compression');
  assert.equal(Number(br.headers['content-length']), brFile.length);

  const gz = await get('/assets/index-B4Y6ew2_.js', { 'accept-encoding': 'gzip' });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.deepEqual(zlib.gunzipSync(gz.body), js);

  const again = await get('/assets/index-B4Y6ew2_.js', { 'accept-encoding': 'br', 'if-none-match': String(br.headers.etag) });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);

  const head = await get('/assets/index-B4Y6ew2_.js', { 'accept-encoding': 'br' }, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers['content-length']), brFile.length);
  assert.equal(head.body.length, 0);

  const plain = await get('/assets/index-B4Y6ew2_.js', { 'accept-encoding': 'identity' });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.deepEqual(plain.body, js, 'no encoding accepted: the file itself, from express.static');
});

test('a hashed file without copies, and a file that is not hashed, still go out compressed per request', async (t) => {
  const { dist, js } = makeDist(); // no precompressAssets: a build made before this
  const get = await serve(t, dist);
  for (const p of ['/assets/index-B4Y6ew2_.js', '/assets/plain.js']) {
    const r = await get(p, { 'accept-encoding': 'br' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-encoding'], 'br');
    assert.deepEqual(zlib.brotliDecompressSync(r.body), js);
  }
  const missing = await get('/assets/gone-AAAAAAAA.js', { 'accept-encoding': 'br' });
  assert.equal(missing.status, 404);
});
