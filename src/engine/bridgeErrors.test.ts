import test from 'node:test';
import assert from 'node:assert/strict';
import { requestTranslation } from './translateBridge.ts';
import { requestDocumentAnswer } from './qaBridge.ts';

const htmlResponse = (status: number) =>
  (async () =>
    new Response('<!DOCTYPE html><html><body>Bad Gateway</body></html>', {
      status,
      headers: { 'content-type': 'text/html' },
    })) as unknown as typeof fetch;

test('translation behind a proxy error page reports the HTTP status, not a JSON parse error', async () => {
  await assert.rejects(
    requestTranslation({ text: 'hello', direction: 'en-vi' }, htmlResponse(502)),
    (err: Error) => /502/.test(err.message) && !/JSON|Unexpected token/i.test(err.message)
  );
});

test('document Q&A behind a proxy error page reports the HTTP status, not a JSON parse error', async () => {
  await assert.rejects(
    requestDocumentAnswer({ query: 'q', passages: [] }, htmlResponse(504)),
    (err: Error) => /504/.test(err.message) && !/JSON|Unexpected token/i.test(err.message)
  );
});

test('a translation that comes back empty is an error, not a blank result', async () => {
  const fetchEmpty = (async () =>
    new Response(JSON.stringify({ translatedText: '   ', source: 'gemini' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
  await assert.rejects(requestTranslation({ text: 'hello', direction: 'en-vi' }, fetchEmpty), /empty/i);
});
