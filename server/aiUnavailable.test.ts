import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerAiRoutes } from './aiRoutes.ts';

// The 503 said both engines were "unavailable" but not how to get either one; the local reason
// ("No module named 'agent_p'") sat in a field the panel never shows.
test('/api/ask and /api/translate 503s say how to enable an engine and why the local one failed', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-ai-503-'));
  const fakePy = path.join(dir, 'python');
  fs.writeFileSync(fakePy, `#!/bin/sh\ncat >/dev/null\necho '{"ok": false, "reason": "No module named agent_p"}'\n`, {
    mode: 0o755,
  });
  const saved = { stub: process.env.RAT_STUB_MODE, key: process.env.GEMINI_API_KEY, api: process.env.API_KEY, bin: process.env.RAT_AGENTP_PYTHON_BIN };
  process.env.RAT_STUB_MODE = '0';
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  process.env.RAT_AGENTP_PYTHON_BIN = fakePy;
  const app = express();
  app.use(express.json());
  registerAiRoutes(app, { pythonRunner: null, hasRatCore: false, runRatCorePython: (async () => ({ ok: false, reason: 'x' })) as never });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [k, v] of [['RAT_STUB_MODE', saved.stub], ['GEMINI_API_KEY', saved.key], ['API_KEY', saved.api], ['RAT_AGENTP_PYTHON_BIN', saved.bin]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (p: string, body: unknown) =>
    fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  for (const res of [
    await post('/api/ask', { query: 'what is x', passages: [{ text: 'x is y' }] }),
    await post('/api/translate', { text: 'hello' }),
  ]) {
    assert.equal(res.status, 503);
    const { error } = (await res.json()) as { error: string };
    assert.match(error, /GEMINI_API_KEY/);
    assert.match(error, /RAT_AGENTP_PYTHON_BIN/);
    assert.match(error, /No module named agent_p/);
  }
});
