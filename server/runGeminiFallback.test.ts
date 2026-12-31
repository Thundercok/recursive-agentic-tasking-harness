import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRatCoreExecutionRoutes } from './ratCoreExecutionRoutes.ts';

// When local rat fails and a Gemini key is set, /api/rat-core/run answers with Gemini. That answer was
// cut at 12000 characters without a word, a Gemini failure hid why rat failed, and a closed tab did
// not stop the Gemini call.

type Gen = (req: { config?: { abortSignal?: AbortSignal } }) => Promise<{ text?: string; usageMetadata?: unknown }>;

async function serve(t: { after: (fn: () => Promise<void> | void) => void }, generateContent: Gen) {
  const saved = { stub: process.env.RAT_STUB_MODE, key: process.env.GEMINI_API_KEY };
  process.env.RAT_STUB_MODE = '0';
  process.env.GEMINI_API_KEY = 'AQ.test-key-for-fallback';
  const app = express();
  app.use(express.json());
  registerRatCoreExecutionRoutes(
    app,
    null,
    {
      runRatCorePython: (async () => ({ ok: false, reason: 'No agent CLI found on PATH.' })) as never,
      runRatCorePythonStream: (async () => ({ ok: false, reason: 'No agent CLI found on PATH.' })) as never,
    },
    { getAiClient: () => ({ models: { generateContent } }) as never }
  );
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [k, v] of [['RAT_STUB_MODE', saved.stub], ['GEMINI_API_KEY', saved.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const post = (url: string, body: unknown, signal?: AbortSignal) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(10_000) });

test('a long Gemini fallback answer comes back whole', async (t) => {
  const answer = `${'line of the answer\n'.repeat(1000)}THE END`;
  const base = await serve(t, async () => ({ text: answer, usageMetadata: { totalTokenCount: 5000 } }));
  const data = (await (await post(`${base}/api/rat-core/run`, { prompt: 'explain', mode: 'ask', project: 'p' })).json()) as {
    winner: { response: string };
    case_report: { answer: string };
  };
  assert.ok(data.winner.response.endsWith('THE END'), `${data.winner.response.length} characters`);
  assert.ok(data.case_report.answer.endsWith('THE END'));
});

test('when Gemini fails too, the reason says why local rat failed as well', async (t) => {
  const base = await serve(t, async () => {
    throw new Error('{"error":{"message":"The model is overloaded.","status":"UNAVAILABLE"}}');
  });
  const data = (await (await post(`${base}/api/rat-core/run`, { prompt: 'explain', mode: 'ask', project: 'p' })).json()) as { reason: string };
  assert.match(data.reason, /overloaded/);
  assert.match(data.reason, /No agent CLI found on PATH/);
  const streamed = await (await post(`${base}/api/rat-core/run/stream`, { prompt: 'explain', mode: 'ask', project: 'p' })).text();
  assert.match(streamed, /No agent CLI found on PATH/);
});

test('closing the request stops the Gemini fallback call', async (t) => {
  let aborted = false;
  let started!: () => void;
  const callStarted = new Promise<void>((r) => (started = r));
  const base = await serve(t, (req) => {
    started();
    return new Promise((_resolve, reject) => {
      req.config?.abortSignal?.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('aborted'));
      });
    });
  });
  const ac = new AbortController();
  const pending = post(`${base}/api/rat-core/run`, { prompt: 'explain', mode: 'ask', project: 'p' }, ac.signal).catch(() => null);
  await Promise.race([callStarted, new Promise((r) => setTimeout(r, 5000))]);
  ac.abort();
  await pending;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(aborted, true);
});
