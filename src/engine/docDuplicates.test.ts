import test from 'node:test';
import assert from 'node:assert/strict';
import { addUploadedDocs } from './pdfParser.ts';
import type { WorkspaceDocument } from '../types';

const doc = (id: string, name: string, text: string): WorkspaceDocument => ({
  id,
  name,
  kind: 'md',
  sizeBytes: text.length,
  addedAt: '2026-01-01',
  category: 'Markdown',
  pages: [{ pageNumber: 1, text }],
});

test('uploading the same file again does not index a second copy that doubles every search hit', () => {
  const lib = [doc('d1', 'guide.md', 'alpha beta')];
  const r = addUploadedDocs(lib, [doc('d2', 'guide.md', 'alpha beta')]);
  assert.equal(r.documents.length, 1);
  assert.deepEqual(r.skipped, ['guide.md']);
});

test('a different file, even with the same name, is still added', () => {
  const lib = [doc('d1', 'guide.md', 'alpha beta')];
  const r = addUploadedDocs(lib, [doc('d2', 'guide.md', 'alpha gamma'), doc('d3', 'new.md', 'n')]);
  assert.deepEqual(r.documents.map((d) => d.id), ['d2', 'd3', 'd1']);
  assert.deepEqual(r.skipped, []);
});
