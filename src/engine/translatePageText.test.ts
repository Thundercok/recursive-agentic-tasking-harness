import test from 'node:test';
import assert from 'node:assert/strict';
import { pageTextForTranslation } from './translateBridge.ts';

test('Translate page sends a typical 3500-character PDF page whole, not its first 2000 characters', () => {
  const page = 'Sentence of a PDF page. '.repeat(146);
  const r = pageTextForTranslation(page);
  assert.equal(r.text, page);
  assert.equal(r.cut, false);
});

test('a page longer than the server takes is cut at its limit and says so', () => {
  const r = pageTextForTranslation('x '.repeat(9000));
  assert.equal(r.cut, true);
  assert.ok(r.text.length <= 12000);
});
