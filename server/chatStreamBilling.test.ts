import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerChatStreamRoute } from './chatStreamRoute.ts';
import { webStateFile } from './env.ts';

function usedTokens(): number {
  try {
    return (JSON.parse(fs.readFileSync(webStateFile('.rat_prepaid_quota.json'), 'utf8')) as { usedTokens: number })
      .usedTokens;
  } catch {
    return 0;
  }
}

// Stopping a Gemini answer half way recorded nothing on the prepaid meter, though the tokens
// streamed so far (and the whole prompt) were spent.
test('a chat stream stopped by the client still records the tokens it used', async (t) => {
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '0';
  let gotFirst!: () => void;
  const firstSent = new Promise<void>((r) => (gotFirst = r));
  const app = express();
  app.use(express.json());
  registerChatStreamRoute(app, {
    pythonRunner: null,
    hasRatCore: false,
    runRatCorePython: (async () => ({ ok: false, reason: 'unused' })) as never,
    getAiClient: () =>
      ({
        models: {
          generateContentStream: async () =>
            (async function* () {
              yield { text: 'x'.repeat(4000), usageMetadata: { totalTokenCount: 2500 } };
              gotFirst();
              for (let i = 0; i < 50; i += 1) {
                await new Promise((r) => setTimeout(r, 50));
                yield { text: 'more ', usageMetadata: { totalTokenCount: 2500 + i } };
              }
            })(),
        },
      }) as never,
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (saved === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = saved;
  });

  const before = usedTokens();
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'write a long essay', bypassDiet: true }),
    signal: ac.signal,
  });
  const reader = res.body!.getReader();
  await reader.read();
  await firstSent;
  ac.abort();
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(usedTokens() - before >= 2500, `meter moved by ${usedTokens() - before}`);
});
