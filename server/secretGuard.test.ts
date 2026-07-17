import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { parseRatCoreRunBody } from './ratCoreExecutors.ts';
import { registerChatStreamRoute } from './chatStreamRoute.ts';
import { findKnownSecrets } from './secretGuard.ts';

const ANTHROPIC = 'sk-ant-api03-' + 'A'.repeat(32);
const GOOGLE = 'AIza' + 'B'.repeat(35);

// The rat shell keeps a typed API key away from the agent and the prompt history (rat/secret_guard.py),
// but the Web Desk sent it on: to the agent CLI, into the raw run log, and to server Gemini.
test('a run prompt that carries an API key is refused, naming the kind of key and where it belongs', () => {
  const r = parseRatCoreRunBody({ prompt: `use my key ${ANTHROPIC} to call the API` });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.match(r.error, /Anthropic API key/);
    assert.match(r.error, /ANTHROPIC_API_KEY/);
    assert.doesNotMatch(r.error, /AAAAAAAAAA/, 'the error must not echo the key');
  }
  assert.equal(parseRatCoreRunBody({ prompt: 'rotate the sk-ant- prefix handling in auth.ts' }).ok, true);
  assert.equal(parseRatCoreRunBody({ prompt: 'why does token: signature mismatch on login' }).ok, true);
});

test('known key shapes are found, prose is not', () => {
  assert.deepEqual(findKnownSecrets(`key=${GOOGLE}`).map((f) => f.name), ['GEMINI_API_KEY']);
  assert.deepEqual(findKnownSecrets('ghp_' + 'c'.repeat(36)).map((f) => f.name), ['GITHUB_TOKEN']);
  assert.deepEqual(findKnownSecrets('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----').map((f) => f.name), [
    'PRIVATE_KEY',
  ]);
  assert.deepEqual(findKnownSecrets('fix the AIza prefix check and the sk-ant- docs'), []);
});

test('/api/chat/stream refuses a new message with a key and never hands it to a model', async (t) => {
  let called = false;
  const app = express();
  app.use(express.json());
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '0';
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: true,
    runRatCorePython: (async () => {
      called = true;
      return { ok: false, reason: 'x' };
    }) as never,
    getAiClient: () => {
      called = true;
      throw new Error('no model in this test');
    },
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (saved === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = saved;
  });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: `my gemini key is ${GOOGLE}, debug this` }] }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string; code: string };
  assert.equal(body.code, 'SECRET_IN_PROMPT');
  assert.match(body.error, /Google API key/);
  assert.equal(called, false);
});
