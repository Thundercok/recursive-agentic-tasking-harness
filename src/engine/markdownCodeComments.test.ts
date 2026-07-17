import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenizeCodeLine } from './markdownPreview.ts';

const kinds = (line: string, lang: string) =>
  tokenizeCodeLine(line, lang).filter((t) => t.kind === 'comment').map((t) => t.text);

test('Python floor division // is not a comment; # still is', () => {
  assert.deepEqual(kinds('half = n // 2  # floor', 'python'), ['# floor']);
});

test('a TypeScript private field #count is not a comment; // still is', () => {
  assert.deepEqual(kinds('this.#count = 1; // bump', 'ts'), ['// bump']);
});

test('shell keeps # comments and an unknown language keeps both', () => {
  assert.deepEqual(kinds('echo hi # say hi', 'bash'), ['# say hi']);
  assert.deepEqual(kinds('x // y', ''), ['// y']);
});
