import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { compression, pickEncoding } from './compression.ts';

// Nothing was compressed: the built Desk went out at 889 KiB (270 KiB as gzip) and API JSON in full. Text responses
// of a known size now go out as br or gzip; a Server-Sent Events stream is never compressed and still flushes each
// event as it is written.

interface Raw {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function get(base: string, p: string, acceptEncoding?: string, method = 'GET'): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}${p}`, { method, headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {} }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end();
  });
}

function decode(r: Raw): string {
  const enc = r.headers['content-encoding'];
  if (enc === 'gzip') return zlib.gunzipSync(r.body).toString('utf8');
  if (enc === 'br') return zlib.brotliDecompressSync(r.body).toString('utf8');
  return r.body.toString('utf8');
}

let releaseSecond!: () => void;

async function serve(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-compress-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const js = `export const parts = ${JSON.stringify(Array.from({ length: 4000 }, (_, i) => `part-${i}`))};\n`;
  fs.writeFileSync(path.join(dir, 'app.js'), js);
  fs.writeFileSync(path.join(dir, 'tiny.css'), 'body{margin:0}\n');
  fs.writeFileSync(path.join(dir, 'pic.png'), Buffer.alloc(4096, 1));
  const app = express();
  app.use(compression());
  app.get('/big.json', (_req, res) => {
    res.json({ rows: Array.from({ length: 500 }, (_, i) => ({ id: i, name: `row ${i}` })) });
  });
  app.get('/small.json', (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/sse', (_req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.flushHeaders();
    const filler = 'x'.repeat(4000); // larger than the threshold: still not held back or compressed
    res.write(`event: progress\ndata: ${JSON.stringify({ n: 1, filler })}\n\n`);
    new Promise<void>((r) => (releaseSecond = r)).then(() => {
      res.write(`event: result\ndata: ${JSON.stringify({ n: 2 })}\n\n`);
      res.end();
    });
  });
  app.get('/pieces', (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.write('{"a":"' + 'y'.repeat(3000));
    res.end('"}');
  });
  app.use(express.static(dir));
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, js };
}

test('pickEncoding prefers br, then gzip, and honours q=0', () => {
  assert.equal(pickEncoding('gzip, deflate, br'), 'br');
  assert.equal(pickEncoding('gzip'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip;q=0.5'), 'gzip');
  assert.equal(pickEncoding('identity'), null);
  assert.equal(pickEncoding('*'), 'br');
  assert.equal(pickEncoding(undefined), null);
});

test('JS from the static folder and API JSON go out compressed, and decode to the same bytes', async (t) => {
  const { base, js } = await serve(t);
  for (const [enc, want] of [['gzip', 'gzip'], ['gzip, deflate, br', 'br']] as const) {
    const file = await get(base, '/app.js', enc);
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-encoding'], want);
    assert.equal(file.headers['content-length'], undefined);
    assert.match(String(file.headers.vary), /Accept-Encoding/);
    assert.equal(decode(file), js);
    assert.ok(file.body.length < js.length / 3, `${file.body.length} vs ${js.length}`);

    const json = await get(base, '/big.json', enc);
    assert.equal(json.headers['content-encoding'], want);
    assert.equal(JSON.parse(decode(json)).rows.length, 500);
  }
  const plain = await get(base, '/app.js');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.body.toString('utf8'), js);
  assert.equal(Number(plain.headers['content-length']), Buffer.byteLength(js));
});

test('small, binary, HEAD and piecewise responses are left as they are', async (t) => {
  const { base } = await serve(t);
  assert.equal((await get(base, '/small.json', 'gzip')).headers['content-encoding'], undefined);
  assert.equal((await get(base, '/tiny.css', 'gzip')).headers['content-encoding'], undefined);
  assert.equal((await get(base, '/pic.png', 'gzip')).headers['content-encoding'], undefined);
  const head = await get(base, '/app.js', 'gzip', 'HEAD');
  assert.equal(head.headers['content-encoding'], undefined);
  const pieces = await get(base, '/pieces', 'gzip');
  assert.equal(pieces.headers['content-encoding'], undefined);
  assert.equal(JSON.parse(pieces.body.toString('utf8')).a.length, 3000);
});

test('a Server-Sent Events stream is not compressed and each event arrives as it is written', async (t) => {
  const { base } = await serve(t);
  const { port } = new URL(base);
  const got = await new Promise<{ headers: http.IncomingHttpHeaders; first: string; rest: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/sse', headers: { 'accept-encoding': 'gzip, br' } }, (res) => {
      res.setEncoding('utf8');
      let buf = '';
      let first = '';
      res.on('data', (c: string) => {
        buf += c;
        if (!first && buf.includes('\n\n')) {
          first = buf;
          buf = '';
          releaseSecond(); // the second event is written only once the first has arrived
        }
      });
      res.on('end', () => resolve({ headers: res.headers, first, rest: buf }));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(got.headers['content-encoding'], undefined);
  assert.match(got.first, /^event: progress\ndata: \{"n":1/);
  assert.match(got.rest, /event: result\ndata: \{"n":2\}/);
});
