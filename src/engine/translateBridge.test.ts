import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatTranslationSourceLabel,
  normalizeTranslationSource,
  requestTranslation,
} from './translateBridge';

function mockJsonFetch(body: unknown, status = 200): typeof fetch {
  return (async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => body,
    }) as Response) as typeof fetch;
}

test('normalizeTranslationSource and formatTranslationSourceLabel distinguish local model vs gemini', () => {
  assert.equal(normalizeTranslationSource('local'), 'local');
  assert.equal(normalizeTranslationSource('opus-mt'), 'local');
  assert.equal(normalizeTranslationSource('argos'), 'local');
  assert.equal(normalizeTranslationSource('gemini'), 'gemini');
  assert.equal(normalizeTranslationSource(undefined), 'gemini');

  assert.equal(formatTranslationSourceLabel('local'), 'local model');
  assert.equal(formatTranslationSourceLabel('gemini'), 'gemini');
});

test('requestTranslation calls /api/translate and preserves local model source', async () => {
  let capturedUrl = '';
  let capturedBody = '';
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(url);
    capturedBody = String(init?.body ?? '');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        direction: 'en-vi',
        translatedText: 'Bộ dịch cục bộ hoạt động ngoại tuyến.',
        glossary: [],
        source: 'local',
        engine: 'opus-mt',
      }),
    } as Response;
  }) as typeof fetch;

  const rec = await requestTranslation(
    { text: 'Local translator works offline.', direction: 'en-vi' },
    fakeFetch
  );
  assert.equal(capturedUrl, '/api/translate');
  assert.deepEqual(JSON.parse(capturedBody), {
    text: 'Local translator works offline.',
    direction: 'en-vi',
  });
  assert.equal(rec.source, 'local');
  assert.equal(rec.engine, 'opus-mt');
  assert.equal(rec.translatedText, 'Bộ dịch cục bộ hoạt động ngoại tuyến.');
});

test('requestTranslation preserves gemini fallback source and surfaces API errors cleanly', async () => {
  const geminiFetch = mockJsonFetch({
    direction: 'vi-en',
    translatedText: 'Credit transfer requires grade C or higher.',
    glossary: [{ source: 'tín chỉ', target: 'credit' }],
    source: 'gemini',
    engine: 'gemini',
  });
  const rec = await requestTranslation(
    { text: 'Chuyển đổi tín chỉ cần đạt điểm C trở lên.', direction: 'vi-en' },
    geminiFetch
  );
  assert.equal(rec.source, 'gemini');
  assert.equal(rec.glossary.length, 1);

  const errorFetch = mockJsonFetch(
    { error: 'Bộ dịch cục bộ chưa sẵn sàng và chưa cấu hình GEMINI_API_KEY.' },
    503
  );
  await assert.rejects(
    () => requestTranslation({ text: 'Hello', direction: 'en-vi' }, errorFetch),
    /GEMINI_API_KEY/
  );
});
