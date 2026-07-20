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

// A Gemini answer that broke off half way (an API error, or the stream going quiet) recorded nothing
// on the prepaid meter, though the prompt and the part that streamed were spent.
test('a chat stream that fails half way still records the tokens it used', async (t) => {
  const saved = process.env.RAT_STUB_MODE;
  process.env.RAT_STUB_MODE = '0';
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
              yield { text: 'x'.repeat(4000), usageMetadata: { totalTokenCount: 1800 } };
              throw new Error('{"error":{"message":"Internal error","status":"INTERNAL"}}');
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
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'write a long essay', bypassDiet: true }),
  });
  const text = await res.text();
  assert.match(text, /"type":"error"/);
  assert.ok(usedTokens() - before >= 1800, `meter moved by ${usedTokens() - before}`);
});
