import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerChatStreamRoute } from './chatStreamRoute.ts';

// Without a Gemini key, chat runs the local agent. It got only the newest message, in build mode:
// a follow-up lost the conversation, and a chat in ask or plan mode ran the mode that edits files.

async function serve(t: { after: (fn: () => Promise<void> | void) => void }) {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevApi = process.env.API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  t.after(() => {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevApi !== undefined) process.env.API_KEY = prevApi;
  });
  const seen: Array<{ prompt: string; mode?: string }> = [];
  const app = express();
  app.use(express.json({ limit: '12mb' }));
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: true,
    runRatCorePython: (async (_s: string, payload: { prompt: string; mode?: string }) => {
      seen.push(payload);
      return { ok: true, data: { ok: true, agent: 'claude', response: 'answer', tokens: 3 } };
    }) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`;
  const post = async (body: unknown) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'p', ...(body as object) }) });
    return { status: res.status, text: await res.text() };
  };
  return { seen, post };
}

test('the local agent behind chat runs in the chat\'s mode, and an unknown mode is refused', async (t) => {
  const { seen, post } = await serve(t);
  await post({ messages: [{ role: 'user', content: 'how does routing work?' }], mode: 'ask' });
  assert.equal(seen[0]?.mode, 'ask');
  await post({ messages: [{ role: 'user', content: 'plan it' }], mode: 'Plan' });
  assert.equal(seen[1]?.mode, 'plan');
  const bad = await post({ messages: [{ role: 'user', content: 'x' }], mode: 'pln' });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /Unknown mode .*pln/);
  assert.equal(seen.length, 2);
});

test('the local agent behind chat sees the earlier turns, not only the newest message', async (t) => {
  const { seen, post } = await serve(t);
  await post({
    messages: [
      { role: 'user', content: 'My service is called kestrel-api.' },
      { role: 'assistant', content: 'Noted: kestrel-api.' },
      { role: 'user', content: 'What is my service called?' },
    ],
    mode: 'ask',
  });
  const prompt = seen[0]?.prompt ?? '';
  assert.match(prompt, /kestrel-api/);
  assert.match(prompt, /What is my service called\?\s*$/);
});
