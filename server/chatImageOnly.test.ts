import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerChatStreamRoute } from './chatStreamRoute.ts';

// An image sent with no text: Gemini got the history without the image (it is attached only to a
// closing user turn), a first message that was only an image was refused as "no message", and the
// local agent, which cannot see images, was sent the assistant's previous reply as the prompt.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function withoutKey(t: { after: (fn: () => void) => void }) {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevApi = process.env.API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  t.after(() => {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevApi !== undefined) process.env.API_KEY = prevApi;
  });
}

async function serve(
  t: { after: (fn: () => Promise<void>) => void },
  deps: Parameters<typeof registerChatStreamRoute>[1]
): Promise<(body: unknown) => Promise<Response>> {
  const app = express();
  app.use(express.json({ limit: '12mb' }));
  registerChatStreamRoute(app, deps);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`;
  return (body) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
}

function geminiRecorder() {
  const calls: Array<{ contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> }> = [];
  const getAiClient = () =>
    ({
      models: {
        async generateContentStream(req: (typeof calls)[number]) {
          calls.push(req);
          return (async function* () {
            yield { text: 'a red dot' };
          })();
        },
      },
    }) as never;
  return { calls, getAiClient };
}

test('an image sent after an assistant reply reaches Gemini', async (t) => {
  const { calls, getAiClient } = geminiRecorder();
  const post = await serve(t, { pythonRunner: null, hasRatCore: false, runRatCorePython: (async () => ({ ok: false, reason: 'x' })) as never, getAiClient });
  const res = await post({
    messages: [
      { role: 'user', content: 'look at this' },
      { role: 'assistant', content: 'send it' },
    ],
    images: [{ mimeType: 'image/png', data: PNG }],
    bypassDiet: true,
  });
  assert.equal(res.status, 200);
  await res.text();
  const last = calls[0]?.contents.at(-1);
  assert.equal(last?.role, 'user');
  assert.ok(last?.parts.some((p) => 'inlineData' in p), JSON.stringify(calls[0]?.contents));
});

test('a first message that is only an image is answered, not refused as empty', async (t) => {
  const { calls, getAiClient } = geminiRecorder();
  const post = await serve(t, { pythonRunner: null, hasRatCore: false, runRatCorePython: (async () => ({ ok: false, reason: 'x' })) as never, getAiClient });
  const res = await post({ messages: [], images: [{ mimeType: 'image/png', data: PNG }], bypassDiet: true });
  assert.equal(res.status, 200, await res.clone().text());
  await res.text();
  assert.ok(calls[0]?.contents.at(-1)?.parts.some((p) => 'inlineData' in p));
});

test('without Gemini, an image is refused with the reason instead of sending the last reply to the local agent', async (t) => {
  withoutKey(t);
  let prompt: string | undefined;
  const post = await serve(t, {
    pythonRunner: null,
    hasRatCore: true,
    runRatCorePython: (async (_s: string, payload: { prompt: string }) => {
      prompt = payload.prompt;
      return { ok: true, data: { ok: true, agent: 'claude', response: 'hi', tokens: 3 } };
    }) as never,
  });
  for (const messages of [
    [
      { role: 'user', content: 'look at this' },
      { role: 'assistant', content: 'It is 4. Delete the build folder to clean up.' },
    ],
    [{ role: 'user', content: 'what is in this picture?' }],
  ]) {
    const res = await post({ messages, images: [{ mimeType: 'image/png', data: PNG }] });
    assert.equal(res.status, 422);
    assert.match(((await res.json()) as { error: string }).error, /image.*GEMINI_API_KEY/i);
  }
  assert.equal(prompt, undefined);
});
