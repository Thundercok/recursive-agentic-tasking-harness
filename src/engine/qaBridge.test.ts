import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatQaSourceLabel,
  normalizeQaSource,
  requestDocumentAnswer,
} from './qaBridge.ts';

const SAMPLE_PASSAGES = [
  {
    docId: 'doc-1',
    docName: 'Quy_che_tin_chi.pdf',
    pageNumber: 8,
    heading: 'Điều 14. Công nhận tín chỉ',
    text: 'Học phần đạt từ điểm C trở lên (6.5/10), độ tương đồng nội dung tối thiểu 80%, thời hạn bảo lưu không quá 5 năm.',
  },
];

describe('qaBridge', () => {
  it('normalizes local vs gemini sources and formats pill labels', () => {
    assert.equal(normalizeQaSource('local'), 'local');
    assert.equal(normalizeQaSource('local-slm'), 'local');
    assert.equal(normalizeQaSource('ollama'), 'local');
    assert.equal(normalizeQaSource('mlx'), 'local');
    assert.equal(normalizeQaSource('gemini'), 'gemini');
    assert.equal(normalizeQaSource(undefined), 'gemini');

    assert.equal(formatQaSourceLabel('local'), 'local model');
    assert.equal(formatQaSourceLabel('gemini'), 'gemini');
  });

  it('calls POST /api/ask and preserves local model source', async () => {
    let calledUrl = '';
    const mockFetch = (async (url: string | URL | Request) => {
      calledUrl = String(url);
      return new Response(
        JSON.stringify({
          found: true,
          title: 'Điều kiện công nhận tín chỉ',
          bullets: [{ term: 'Điểm đạt', detail: 'từ điểm C trở lên (6.5/10).' }],
          primarySourceIndex: 0,
          sectionLabel: 'Điều 14',
          source: 'local',
          engine: 'local-slm',
          model: 'qwen3:4b-instruct',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await requestDocumentAnswer(
      { query: 'Điều kiện điểm là gì?', passages: SAMPLE_PASSAGES },
      mockFetch
    );

    assert.equal(calledUrl, '/api/ask');
    assert.equal(result.found, true);
    assert.equal(result.source, 'local');
    assert.equal(result.engine, 'local-slm');
    assert.equal(result.bullets.length, 1);
    assert.equal(formatQaSourceLabel(result.source), 'local model');
  });

  it('handles gemini fallback and propagates server errors cleanly', async () => {
    const geminiFetch = (async () =>
      new Response(
        JSON.stringify({
          found: true,
          title: 'Tóm tắt tín chỉ',
          bullets: [{ term: 'Bảo lưu', detail: 'không quá 5 năm.' }],
          primarySourceIndex: 0,
          source: 'gemini',
          engine: 'gemini',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const geminiRes = await requestDocumentAnswer(
      { query: 'Bảo lưu bao lâu?', passages: SAMPLE_PASSAGES },
      geminiFetch
    );
    assert.equal(geminiRes.source, 'gemini');
    assert.equal(formatQaSourceLabel(geminiRes.source), 'gemini');

    const failFetch = (async () =>
      new Response(
        JSON.stringify({
          error: 'Bộ hỏi đáp cục bộ (Agent-P Local SLM) chưa sẵn sàng và chưa cấu hình GEMINI_API_KEY.',
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        requestDocumentAnswer(
          { query: 'Bảo lưu bao lâu?', passages: SAMPLE_PASSAGES },
          failFetch
        ),
      /GEMINI_API_KEY/
    );
  });
});
