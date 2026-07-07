import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getExtension,
  listExtensions,
  registerExtension,
  resolveExtension,
  unregisterExtension,
} from './extensions.ts';
import './quizExtension.ts';
import type { QuizExtensionPayload } from './quizExtension.ts';
import './libraryExtension.ts';
import type { LibraryExtensionPayload } from './libraryExtension.ts';
import { routeInput } from './goalRouter.ts';
import type { WorkspaceDocument } from '../types.ts';

const SAMPLE_DOC: WorkspaceDocument = {
  id: 'doc-dsa',
  name: 'DSA_Graph.pdf',
  kind: 'pdf',
  sizeBytes: 2048,
  addedAt: '2026-12-03',
  category: 'DSA',
  pages: [
    {
      pageNumber: 4,
      heading: 'Dijkstra Algorithm',
      text: 'Dijkstra finds shortest paths in graphs with non-negative edge weights in O((V + E) log V) using a binary heap.',
    },
  ],
};

describe('dynamic extension registry', () => {
  it('registers built-in quiz extension and resolves quiz:/ôn tập: inputs dynamically', () => {
    const ext = getExtension('quiz');
    assert.ok(ext, 'quiz extension should be registered by default');
    assert.ok(listExtensions().some((e) => e.id === 'quiz'));

    const resolved1 = resolveExtension('quiz: Dijkstra');
    assert.ok(resolved1);
    assert.equal(resolved1.extension.id, 'quiz');
    assert.equal(resolved1.payload, 'Dijkstra');

    const resolved2 = resolveExtension('ôn tập: Cây đỏ-đen');
    assert.ok(resolved2);
    assert.equal(resolved2.extension.id, 'quiz');
    assert.equal(resolved2.payload, 'Cây đỏ-đen');

    const routed = routeInput('quiz: Dijkstra');
    assert.equal(routed.kind, 'extension');
    assert.equal(routed.extensionId, 'quiz');
    assert.equal(routed.tab, 'extension');
    assert.equal(routed.payload, 'Dijkstra');
  });

  it('supports registering and resolving custom extensions at runtime', async () => {
    registerExtension({
      id: 'flashcards',
      label: 'thẻ nhớ',
      toolTag: 'flashcard_agent',
      match(input) {
        const m = input.match(/^flashcards?\s*[:\-]?\s*(.*)$/i);
        return m ? { matched: true, payload: m[1].trim(), label: 'tạo thẻ nhớ' } : null;
      },
      async run(input) {
        const topic = input.replace(/^flashcards?\s*[:\-]?\s*/i, '').trim();
        return {
          extensionId: 'flashcards',
          extensionLabel: 'thẻ nhớ',
          viewSpec: {
            kind: 'cards',
            title: `Thẻ nhớ: ${topic || 'Tổng hợp'}`,
            cards: [{ title: 'Khái niệm', body: 'Nội dung thẻ thử nghiệm' }],
          },
          payload: { topic },
        };
      },
    });

    try {
      const route = routeInput('flashcard: Dynamic Programming');
      assert.equal(route.kind, 'extension');
      assert.equal(route.extensionId, 'flashcards');
      assert.equal(route.payload, 'Dynamic Programming');

      const resolved = resolveExtension('flashcard: Dynamic Programming');
      assert.ok(resolved);
      const result = await resolved.extension.run('flashcard: Dynamic Programming', {
        documents: [SAMPLE_DOC],
      });
      assert.equal(result.extensionId, 'flashcards');
      assert.equal(result.viewSpec.kind, 'cards');
      assert.equal(result.viewSpec.title, 'Thẻ nhớ: Dynamic Programming');
    } finally {
      unregisterExtension('flashcards');
    }

    assert.equal(getExtension('flashcards'), undefined);
  });

  it('runs quiz extension cleanly with zero documents and with mocked /api/quiz', async () => {
    const ext = getExtension('quiz');
    assert.ok(ext);

    const emptyRun = await ext.run('quiz: Dijkstra', { documents: [] });
    assert.equal(emptyRun.extensionId, 'quiz');
    assert.equal(emptyRun.viewSpec.kind, 'quiz');
    assert.equal((emptyRun.payload as QuizExtensionPayload).quiz, null);

    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          title: 'Ôn tập: Dijkstra',
          questions: [
            {
              question: 'Độ phức tạp của Dijkstra với binary heap là gì?',
              options: ['O(V^2)', 'O((V + E) log V)', 'O(V)', 'O(E)'],
              correctIndex: 1,
              explanation: 'Dùng priority queue đạt O((V + E) log V).',
              sourcePage: 4,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const liveRun = await ext.run('quiz: Dijkstra', {
      documents: [SAMPLE_DOC],
      selectedDocId: SAMPLE_DOC.id,
      fetchImpl: mockFetch,
    });
    const payload = liveRun.payload as QuizExtensionPayload;
    assert.equal(liveRun.viewSpec.kind, 'quiz');
    assert.ok(payload.quiz);
    assert.equal(payload.quiz.questions.length, 1);
    assert.equal(payload.quiz.questions[0].sourcePage, 4);
  });

  it('registers document library as an on-demand extension instead of hardcoded core route', async () => {
    const ext = getExtension('library');
    assert.ok(ext, 'library extension should be registered');

    const routed = routeInput('thư viện');
    assert.equal(routed.kind, 'extension');
    assert.equal(routed.extensionId, 'library');
    assert.equal(routed.tab, 'extension');

    const emptyRes = await ext.run('library', { documents: [] });
    assert.equal(emptyRes.extensionId, 'library');
    assert.equal(emptyRes.viewSpec.kind, 'cards');
    assert.equal((emptyRes.payload as LibraryExtensionPayload).documents.length, 0);

    const populatedRes = await ext.run('tệp: DSA', { documents: [SAMPLE_DOC] });
    assert.equal(populatedRes.viewSpec.kind, 'table');
    assert.equal((populatedRes.payload as LibraryExtensionPayload).documents.length, 1);
    assert.equal(populatedRes.viewSpec.rows?.[0]?.cells[0], 'DSA_Graph.pdf');
  });
});
