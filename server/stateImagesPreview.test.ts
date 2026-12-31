import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { registerArtifactRoutes } from './artifactRoutes.ts';

// An image attached in the Desk is kept in <state>/images (rat.images.keep): its chip opens it with preview and download,
// which refused it with 403 "Path is outside the allowed workspace directories".
async function serve(run: (base: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  registerArtifactRoutes(app);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

test('an attached image in the state folder previews and downloads; nothing else in the state folder does', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-stimg-'));
  const state = path.join(base, 'state');
  const images = path.join(state, 'images');
  fs.mkdirSync(images, { recursive: true });
  const img = path.join(images, 'b1ff9c8ea3a7.png');
  fs.writeFileSync(img, PNG);
  fs.writeFileSync(path.join(state, 'wakeup_state.json'), '{"secret": 1}');
  const outside = path.join(base, 'outside.txt');
  fs.writeFileSync(outside, 'outside');
  fs.symlinkSync(path.join(state, 'wakeup_state.json'), path.join(images, 'state-link.png'));
  fs.symlinkSync(outside, path.join(images, 'out-link.png'));
  const old = process.env.RAT_STATE_DIR;
  process.env.RAT_STATE_DIR = state;
  try {
    await serve(async (url) => {
      const get = (route: string, p: string) => fetch(`${url}/api/rat/${route}?path=${encodeURIComponent(p)}&project=repo0`);
      const pre = await get('preview', img);
      assert.equal(pre.status, 200, await pre.clone().text());
      const dl = await get('download', img);
      assert.equal(dl.status, 200);
      assert.deepEqual(Buffer.from(await dl.arrayBuffer()), PNG);
      for (const bad of [
        path.join(images, '..', 'wakeup_state.json'),
        `${images}/../wakeup_state.json`,
        path.join(state, 'wakeup_state.json'),
        path.join(images, 'state-link.png'),
        path.join(images, 'out-link.png'),
      ]) {
        for (const route of ['preview', 'download']) {
          const res = await get(route, bad);
          assert.equal(res.status, 403, `${route} ${bad}`);
        }
      }
    });
  } finally {
    if (old === undefined) delete process.env.RAT_STATE_DIR;
    else process.env.RAT_STATE_DIR = old;
    fs.rmSync(base, { recursive: true, force: true });
  }
});
