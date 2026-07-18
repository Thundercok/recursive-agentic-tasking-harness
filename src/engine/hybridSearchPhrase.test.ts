import test from 'node:test';
import assert from 'node:assert/strict';
import { hybridSearchPages } from './hybridSearch.ts';
import type { WorkspaceDocument } from '../types.ts';

const doc = (id: string, name: string, text: string) =>
  ({ id, name, kind: 'md', category: 'x', sizeBytes: 1, pages: [{ pageNumber: 1, text }] }) as unknown as WorkspaceDocument;

test('a stop word in the middle of the query does not invent a phrase ("hợp đồng với khách hàng" ≠ "đông khách")', () => {
  const docs = [
    doc('a', 'contract.md', 'Điều khoản hợp đồng với khách hàng doanh nghiệp được ký năm nay.'),
    doc('b', 'cafe.md', 'Quán cà phê luôn đông khách vào buổi sáng cuối tuần ở trung tâm.'),
  ];
  const hits = hybridSearchPages(docs, 'hợp đồng với khách hàng');
  assert.deepEqual(hits.map((h) => h.docName), ['contract.md']);
});

test('the snippet centres on the matched phrase, not an earlier word that only shares a syllable', () => {
  const text = 'Thanh toán ' + 'x '.repeat(200) + ' quy định an toàn lao động trong nhà máy.';
  const [hit] = hybridSearchPages([doc('c', 'safety.md', text)], 'an toàn');
  assert.ok(hit);
  assert.match(hit.snippet, /an toàn lao động/);
});
