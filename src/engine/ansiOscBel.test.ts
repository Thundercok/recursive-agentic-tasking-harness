import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnsiText } from './ansiRenderer.ts';

const plain = (s: string) => parseAnsiText(s).map((l) => l.plain).join('\n');

test('OSC 8 hyperlinks and window titles ended by BEL do not leak "8;;https://…" into Debug output', () => {
  assert.equal(plain('see \x1b]8;;https://x.test\x07link\x1b]8;;\x07 done'), 'see link done');
  assert.equal(plain('\x1b]0;user@host: ~/repo\x07$ ls'), '$ ls');
});

test('DCS strings (ESC P … ESC \\) are dropped too', () => {
  assert.equal(plain('x\x1bP1$r0m\x1b\\y'), 'xy');
});

test('a stray BEL is still not shown', () => {
  assert.equal(plain('done\x07'), 'done');
});
