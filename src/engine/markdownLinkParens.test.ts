import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInlineMarkdown } from './markdownPreview.ts';

test('a link whose URL holds balanced parentheses keeps its whole URL', () => {
  assert.deepEqual(parseInlineMarkdown('See [RAII](https://en.wikipedia.org/wiki/RAII_(programming)) for details'), [
    { type: 'text', text: 'See ' },
    { type: 'link', text: 'RAII', href: 'https://en.wikipedia.org/wiki/RAII_(programming)' },
    { type: 'text', text: ' for details' },
  ]);
});

test('a plain link followed by a parenthesis still ends at its own closing paren', () => {
  assert.deepEqual(parseInlineMarkdown('([docs](https://example.com/a))'), [
    { type: 'text', text: '(' },
    { type: 'link', text: 'docs', href: 'https://example.com/a' },
    { type: 'text', text: ')' },
  ]);
});
