import test from 'node:test';
import assert from 'node:assert/strict';
import { foldedIncludes } from './hybridSearch.ts';

test('the sidebar thread filter finds "Dự án ..." when typed as "du an" or with NFD accents', () => {
  assert.equal(foldedIncludes('Sửa lỗi dự án RAT', 'du an'), true);
  assert.equal(foldedIncludes('Sửa lỗi dự án RAT', 'dự án'.normalize('NFD')), true);
  assert.equal(foldedIncludes('Refactor auth', 'du an'), false);
  assert.equal(foldedIncludes('anything', '   '), true);
});
