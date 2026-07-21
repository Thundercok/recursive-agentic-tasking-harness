import test from 'node:test';
import assert from 'node:assert/strict';
import { hybridSearchPages, tokenize } from './hybridSearch.ts';
import type { WorkspaceDocument } from '../types';

const doc = (id: string, text: string): WorkspaceDocument => ({
  id,
  name: `${id}.txt`,
  kind: 'txt',
  sizeBytes: text.length,
  addedAt: '2026-01-01',
  category: 'Text File',
  pages: [{ pageNumber: 1, text }],
});

test('a Russian document can be searched', () => {
  const docs = [doc('ru', 'Привет мир. Это документ о кошках и собаках.'), doc('en', 'Notes about deployment and servers.')];
  const hits = hybridSearchPages(docs, 'кошках');
  assert.equal(hits[0]?.docId, 'ru');
});

test('a Japanese or Chinese document can be searched', () => {
  const docs = [doc('jp', 'これは猫についての文書です。犬の話もあります。'), doc('en', 'Notes about deployment and servers.')];
  assert.equal(hybridSearchPages(docs, '猫について')[0]?.docId, 'jp');
  assert.equal(hybridSearchPages(docs, '犬の話')[0]?.docId, 'jp');
});

test('Latin and Vietnamese tokens are unchanged', () => {
  assert.deepEqual(tokenize('Hợp đồng với khách hàng'), ['hop', 'dong', 'khach', 'hang']);
  assert.deepEqual(tokenize('Deploy the API-server v2'), ['deploy', 'api', 'server', 'v2']);
});
