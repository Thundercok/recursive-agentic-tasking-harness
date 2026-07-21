import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnsiText } from './ansiRenderer.ts';

const plain = (s: string) => parseAnsiText(s).map((l) => l.plain).join('\n');

test('backspace erases the character before it, as a terminal shows it', () => {
  assert.equal(plain('ab\bc'), 'ac');
  // man/help pages bold and underline by overstriking: "N\bN" and "_\bN" show as N.
  assert.equal(plain('N\bNA\bAM\bME\bE'), 'NAME');
  assert.equal(plain('_\bf_\bi_\bl_\be'), 'file');
});
