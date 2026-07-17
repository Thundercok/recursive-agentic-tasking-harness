import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInlineMarkdown } from './markdownPreview.ts';

test('spaced asterisks in arithmetic stay plain text', () => {
  assert.deepEqual(parseInlineMarkdown('Total = a * b * c'), [{ type: 'text', text: 'Total = a * b * c' }]);
});

test('glob patterns like *.ts and *.md stay plain text', () => {
  assert.deepEqual(parseInlineMarkdown('match *.ts and *.md files'), [
    { type: 'text', text: 'match *.ts and *.md files' },
  ]);
});

test('real emphasis still renders', () => {
  assert.deepEqual(parseInlineMarkdown('a *word* and **bold**'), [
    { type: 'text', text: 'a ' },
    { type: 'italic', text: 'word' },
    { type: 'text', text: ' and ' },
    { type: 'bold', text: 'bold' },
  ]);
});
