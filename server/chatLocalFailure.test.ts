import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerChatStreamRoute } from './chatStreamRoute.ts';

async function post(run: () => Promise<unknown>): Promise<{ status: number; body: { code?: string; error?: string } }> {
  const app = express();
  app.use(express.json());
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: true,
    runRatCorePython: run as never,
    getAiClient: undefined,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'p', messages: [{ role: 'user', content: 'hi' }], bypassDiet: true }),
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('without a Gemini key, a failed local rat run reports its own error', async (t) => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevApi = process.env.API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  t.after(() => {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevApi !== undefined) process.env.API_KEY = prevApi;
  });

  const failed = await post(async () => ({
    ok: true,
    data: { schema: 'rat.execution/1', ok: false, error: 'claude: usage limit reached' },
  }));
  assert.equal(failed.status, 502);
  assert.equal(failed.body.code, 'LOCAL_RUN_FAILED');
  assert.match(failed.body.error ?? '', /usage limit reached/);

  const timedOut = await post(async () => ({ ok: false, reason: 'rat timed out' }));
  assert.equal(timedOut.status, 502);
  assert.match(timedOut.body.error ?? '', /rat timed out/);
});

// The local agent behind chat got 45 s, while an agent turn from the run route gets 125 s; normal
// Claude or Gemini CLI turns take longer than 45 s, so chat failed with "rat timed out" where /run worked.
test('the local agent behind chat gets as long as a run does', async (t) => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevApi = process.env.API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  t.after(() => {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevApi !== undefined) process.env.API_KEY = prevApi;
  });
  let given = 0;
  await post((async (_s: string, _p: unknown, timeoutMs: number) => {
    given = timeoutMs;
    return { ok: true, data: { ok: true, agent: 'claude', response: 'hi', tokens: 3 } };
  }) as never).catch(() => undefined); // the answer is an event stream, not JSON
  assert.ok(given >= 125_000, `chat gave the agent ${given} ms`);
});

// History that ends with the assistant's reply sent that reply to the local agent as the new prompt.
test('a chat whose last message is not the user\'s is refused, not answered as if the reply were the question', async (t) => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevApi = process.env.API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  t.after(() => {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevApi !== undefined) process.env.API_KEY = prevApi;
  });
  const app = express();
  app.use(express.json());
  let prompt: string | undefined;
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: true,
    runRatCorePython: (async (_s: string, payload: { prompt: string }) => {
      prompt = payload.prompt;
      return { ok: true, data: { ok: true, agent: 'claude', response: 'hi', tokens: 3 } };
    }) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      project: 'p',
      messages: [
        { role: 'user', content: 'what is 2+2' },
        { role: 'assistant', content: 'It is 4. Delete the build folder to clean up.' },
      ],
    }),
  });
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as { error: string }).error, /last message/i);
  assert.equal(prompt, undefined);
});

test('an image sent with no text after an assistant reply is still accepted', async (t) => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevApi = process.env.API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  t.after(() => {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevApi !== undefined) process.env.API_KEY = prevApi;
  });
  const app = express();
  app.use(express.json());
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: false,
    runRatCorePython: (async () => ({ ok: false, reason: 'x' })) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      project: 'p',
      messages: [
        { role: 'user', content: 'look at this' },
        { role: 'assistant', content: 'send it' },
        { role: 'user', content: '' },
      ],
      images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    }),
  });
  assert.notEqual(res.status, 400);
  await res.body?.cancel();
});

// Every chat message was cut to 16000 characters without a word; a pasted log with the question
// at the end reached the agent without the question.
test('the newest chat message reaches the agent whole, and one past the run limit is refused', async (t) => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevApi = process.env.API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  t.after(() => {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevApi !== undefined) process.env.API_KEY = prevApi;
  });
  const app = express();
  app.use(express.json({ limit: '12mb' }));
  let prompt = '';
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: true,
    runRatCorePython: (async (_s: string, payload: { prompt: string }) => {
      prompt = payload.prompt;
      return { ok: true, data: { ok: true, agent: 'claude', response: 'hi', tokens: 3 } };
    }) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`;
  const send = (content: string) =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'p', message: content }) });

  const log = 'ERROR something failed at line 12\n'.repeat(700); // ~23800 characters
  const ok = await send(`${log}\nWhy does this fail?`);
  await ok.text();
  assert.match(prompt, /Why does this fail\?$/);

  const huge = await send('x'.repeat(250_000));
  assert.equal(huge.status, 413);
  assert.match(((await huge.json()) as { error: string }).error, /250000/);
});

// A loop-guard stop or a cancel was answered as "Local agent run failed: <the partial answer>".
test('a local run that rat stopped is a stopped reply with its partial answer, not a failure', async (t) => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevApi = process.env.API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  t.after(() => {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevApi !== undefined) process.env.API_KEY = prevApi;
  });
  const reply = async (data: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    registerChatStreamRoute(app, {
      pythonRunner: null,
      hasRatCore: true,
      runRatCorePython: (async () => ({ ok: true, data })) as never,
    });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: 'p', messages: [{ role: 'user', content: 'hi' }], bypassDiet: true }),
      });
      return { status: res.status, text: await res.text() };
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
  const looped = await reply({ ok: true, agent: 'claude', response: 'Half an answer.', tokens: 5, stopped: 'loop_guard', stoppedDetail: 'Bash repeated 3 times' });
  assert.equal(looped.status, 200);
  assert.match(looped.text, /Half an answer\.\\n\\n■ Stopped by rat: Bash repeated 3 times\./);
  assert.match(looped.text, /"stopped":"loop_guard"/);
  const cancelled = await reply({ ok: true, agent: 'claude', response: '', tokens: 0, stopped: 'cancelled' });
  assert.equal(cancelled.status, 200);
  assert.match(cancelled.text, /Stopped: the run was cancelled/);
  assert.doesNotMatch(cancelled.text, /failed/i);
});
