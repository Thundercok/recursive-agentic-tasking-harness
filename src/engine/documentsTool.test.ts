import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQaPassages, saveDocsToStorage, splitTextIntoPages, pdfIndexNotice } from './pdfParser.ts';
import type { SearchHit, WorkspaceDocument } from '../types.ts';

test('document Q&A sends the page text, not only the 220-character search snippet', () => {
  const pageText = 'Intro. ' + 'filler '.repeat(60) + 'The retention period is 30 days for audit logs.';
  const docs = [{ id: 'd', name: 'policy.md', kind: 'md', category: 'x', sizeBytes: 1, pages: [{ pageNumber: 1, text: pageText }] }] as unknown as WorkspaceDocument[];
  const hits = [{ docId: 'd', docName: 'policy.md', pageNumber: 1, snippet: 'Intro. filler filler…', score: 1, bm25Score: 1, semanticScore: 1, matchedTerms: [] }] as unknown as SearchHit[];
  const [passage] = buildQaPassages(hits, docs);
  assert.match(passage.text, /30 days/);
});

test('a # comment inside a fenced code block does not start a new section', () => {
  const md = '# Setup\n\nRun this:\n\n```bash\n# install deps\nnpm i\n```\n\nDone.\n\n## Usage\n\nCall it.';
  const pages = splitTextIntoPages(md);
  assert.deepEqual(pages.map((p) => p.heading), ['Setup', 'Usage']);
  assert.match(pages[0].text, /npm i[\s\S]*Done\./);
});

test('indexing only part of a long PDF is announced', () => {
  assert.match(pdfIndexNotice('book.pdf', 200, 60) ?? '', /60 of 200/);
  assert.equal(pdfIndexNotice('short.pdf', 12, 12), null);
});

test('documents too big for browser storage are reported instead of silently vanishing on reload', () => {
  const full = { setItem: () => { throw new DOMException('quota', 'QuotaExceededError'); } };
  assert.equal(saveDocsToStorage(full, []), false);
  const ok = { setItem: () => {} };
  assert.equal(saveDocsToStorage(ok, []), true);
});
