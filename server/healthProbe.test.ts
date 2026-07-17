import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';

// /api/health said hasPythonBridge: true for a RAT_PYTHON_BIN that does not exist (or a Python
// without rat's dependencies) while every rat route failed; it only checked that a runner was named.
test('/api/health reports whether the Python that runs rat can actually import it', async (t) => {
  const saved = process.env.RAT_PYTHON_BIN;
  process.env.RAT_PYTHON_BIN = '/nonexistent/rat-test-python3';
  t.after(() => {
    if (saved === undefined) delete process.env.RAT_PYTHON_BIN;
    else process.env.RAT_PYTHON_BIN = saved;
  });
  const { app } = await createApp({ apiOnly: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/health`;

  type Health = { hasPythonBridge: boolean; pythonBridge: { ok: boolean | null; error?: string } };
  let health = (await (await fetch(url)).json()) as Health;
  const until = Date.now() + 10_000;
  while (health.pythonBridge?.ok === null && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
    health = (await (await fetch(url)).json()) as Health;
  }
  assert.equal(health.pythonBridge.ok, false);
  assert.equal(health.hasPythonBridge, false);
  assert.match(health.pythonBridge.error ?? '', /rat-test-python3/);
  assert.match(health.pythonBridge.error ?? '', /RAT_PYTHON_BIN|uv sync/);
});
