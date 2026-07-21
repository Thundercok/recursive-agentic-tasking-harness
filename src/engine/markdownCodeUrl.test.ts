import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenizeCodeLine } from './markdownPreview.ts';

const commentText = (line: string, lang: string) =>
  tokenizeCodeLine(line, lang).filter((t) => t.kind === 'comment').map((t) => t.text);

test('a URL in a code block is not coloured as a // comment', () => {
  assert.deepEqual(commentText('curl https://example.com/api -o out.json', ''), []);
  assert.deepEqual(commentText('<a>see https://example.com</a>', 'html'), []);
  assert.deepEqual(commentText('background: url(http://x.test/a.png);', 'css'), []);
});

test('a real // comment after a URL-free line is still a comment', () => {
  assert.deepEqual(commentText('const a = 1; // note', 'ts'), ['// note']);
  assert.deepEqual(commentText('fetch(u) // see https://x.test', 'js'), ['// see https://x.test']);
});
