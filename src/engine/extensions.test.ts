import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getExtension,
  listExtensions,
  registerExtension,
  resolveExtension,
  unregisterExtension,
} from './extensions.ts';
import './harnessExtension.ts';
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
  it('registers built-in harness and library extensions dynamically', () => {
    const harness = getExtension('harness');
    assert.ok(harness, 'harness extension should be registered by default');
    assert.ok(listExtensions().some((e) => e.id === 'harness'));
    assert.ok(listExtensions().some((e) => e.id === 'library'));

    const resolved = resolveExtension('agent: kiểm tra kiến trúc');
    assert.ok(resolved);
    assert.equal(resolved.extension.id, 'harness');
    assert.equal(resolved.payload, 'kiểm tra kiến trúc');

    const routed = routeInput('@claude rà soát diff');
    assert.equal(routed.kind, 'extension');
    assert.equal(routed.extensionId, 'harness');
    assert.equal(routed.tab, 'extension');
    assert.equal(routed.payload, 'rà soát diff');
  });

  it('supports registering and resolving custom extensions at runtime', async () => {
    registerExtension({
      id: 'snippets',
      label: 'đoạn mã',
      toolTag: 'snippet_agent',
      match(input) {
        const m = input.match(/^snippets?\s*[:\-]?\s*(.*)$/i);
        return m ? { matched: true, payload: m[1].trim(), label: 'lưu đoạn mã' } : null;
      },
      async run(input) {
        const topic = input.replace(/^snippets?\s*[:\-]?\s*/i, '').trim();
        return {
          extensionId: 'snippets',
          extensionLabel: 'đoạn mã',
          viewSpec: {
            kind: 'cards',
            title: `Đoạn mã: ${topic || 'Tổng hợp'}`,
            cards: [{ title: 'Mẫu', body: 'Nội dung thử nghiệm' }],
          },
          payload: { topic },
        };
      },
    });

    try {
      const route = routeInput('snippet: Dynamic Programming');
      assert.equal(route.kind, 'extension');
      assert.equal(route.extensionId, 'snippets');
      assert.equal(route.payload, 'Dynamic Programming');

      const resolved = resolveExtension('snippet: Dynamic Programming');
      assert.ok(resolved);
      const result = await resolved.extension.run('snippet: Dynamic Programming', {
        documents: [SAMPLE_DOC],
      });
      assert.equal(result.extensionId, 'snippets');
      assert.equal(result.viewSpec.kind, 'cards');
      assert.equal(result.viewSpec.title, 'Đoạn mã: Dynamic Programming');
    } finally {
      unregisterExtension('snippets');
    }

    assert.equal(getExtension('snippets'), undefined);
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
