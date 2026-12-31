import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';

async function serve(t: test.TestContext) {
  const { app, closeFrontend } = await createApp({ apiOnly: true });
  t.after(closeFrontend);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('the Desk serves what plays (nothing off macOS) and refuses any control but toggle, next, prev', async (t) => {
  const base = await serve(t);
  const got = await fetch(`${base}/api/rat/now-playing`);
  assert.equal(got.status, 200);
  const state = (await got.json()) as { playing: boolean };
  if (process.platform !== 'darwin') assert.deepEqual(state, { playing: false });

  for (const action of ['rm -rf /', 'togglePlayPause', '', 42, null]) {
    const res = await fetch(`${base}/api/rat/now-playing/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    assert.equal(res.status, 400, `action ${JSON.stringify(action)}`);
    assert.equal(((await res.json()) as { ok: boolean }).ok, false);
  }
  if (process.platform !== 'darwin') {
    const res = await fetch(`${base}/api/rat/now-playing/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'toggle' }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: false, playing: false });
  }
});

test('the media commands run without a shell, never invoke osascript, and keep a time limit', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, 'nowPlayingRoutes.ts'), 'utf8');
  assert.doesNotMatch(src, /\bexec\(|execSync|spawn\(|shell:\s*true|osascript/);
  assert.equal((src.match(/execFileAsync\(/g) ?? []).length, 2);
  assert.equal((src.match(/timeout: 1_500/g) ?? []).length, 2);
  assert.match(src, /process\.platform !== 'darwin'/);
});

test('the top bar shows what plays', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'components', 'WorkGraphWorkspace.tsx'), 'utf8');
  assert.match(src, /<NowPlayingPill \/>/);
});
