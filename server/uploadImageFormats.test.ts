import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatDiagnosticsArchiveRoutes } from './ratDiagnosticsArchiveRoutes.ts';
import { createRatCoreExecutors, venvPython } from './ratCoreExecutors.ts';
import { ROOT_DIR } from './env.ts';

// HEIC (iPhone photos) and TIFF were refused with "Unsupported or missing image data URL" although rat.images.keep
// converts them. A 2×2 TIFF made with Pillow:
const TIFF =
  'SUkqAAgAAAAKAAABBAABAAAAAgAAAAEBBAABAAAAAgAAAAIBAwADAAAAhgAAAAMBAwABAAAAAQAAAAYBAwABAAAAAgAAABEBBAABAAAAjAAAABUBAwABAAAAAwAAABYBBAABAAAAAgAAABcBBAABAAAADAAAABwBAwABAAAAAQAAAAAAAAAIAAgACADIHh7IHh7IHh7IHh4=';

async function serve(t: test.TestContext, executors: ReturnType<typeof createRatCoreExecutors>) {
  const app = express();
  app.use(express.json({ limit: '16mb' }));
  registerRatDiagnosticsArchiveRoutes(app, executors);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (body: unknown) => {
    const res = await fetch(`${base}/api/rat/images`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
}

test('the image upload passes HEIC and TIFF on to rat, also when the browser gives no image type', async (t) => {
  const asked: string[] = [];
  const fake = {
    runRatCorePython: async (_s: unknown, payload: { ext: string }) => {
      asked.push(payload.ext);
      return { ok: true, data: { ok: true, path: `/s/images/x.png`, name: 'x.png' } };
    },
    runRatCorePythonStream: async () => ({ ok: true, data: {} }),
  } as unknown as ReturnType<typeof createRatCoreExecutors>;
  const post = await serve(t, fake);
  for (const [mime, filename] of [
    ['image/heic', 'IMG_0001.HEIC'],
    ['image/heif', 'a.heif'],
    ['image/tiff', 'scan.tif'],
    ['application/octet-stream', 'IMG_0002.HEIC'],
    ['', 'scan.TIFF'],
  ]) {
    const r = await post({ dataUrl: `data:${mime};base64,AAAA`, filename });
    assert.equal(r.status, 200, `${mime} ${filename}: ${JSON.stringify(r.body)}`);
  }
  assert.deepEqual(asked, ['heic', 'heif', 'tiff', 'heic', 'tiff']);
  const svg = await post({ dataUrl: 'data:image/svg+xml;base64,AAAA', filename: 'logo.svg' });
  assert.equal(svg.status, 400);
  assert.match(svg.body.error, /PNG, JPEG/);
  assert.doesNotMatch(svg.body.error, /data URL/);
});

test('a TIFF attached in the Desk is kept as a PNG', { skip: !venvPython(ROOT_DIR) && 'no .venv' }, async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-tiff-'));
  const saved = process.env.RAT_STATE_DIR;
  process.env.RAT_STATE_DIR = state;
  t.after(() => {
    if (saved === undefined) delete process.env.RAT_STATE_DIR;
    else process.env.RAT_STATE_DIR = saved;
    fs.rmSync(state, { recursive: true, force: true });
  });
  const runner = { bin: venvPython(ROOT_DIR)!, baseArgs: ['-m', 'rat'], label: 'venv' };
  const post = await serve(t, createRatCoreExecutors(runner, true));
  const r = await post({ dataUrl: `data:image/tiff;base64,${TIFF}`, filename: 'scan.tiff' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  assert.match(r.body.path, /\.png$/);
  assert.ok(fs.existsSync(r.body.path));
  assert.equal(fs.readFileSync(r.body.path).subarray(1, 4).toString(), 'PNG');
});
