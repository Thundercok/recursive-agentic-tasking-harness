import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnsiLine } from './ansiRenderer.ts';

test('tput sgr0 output (ESC ( B before the reset) shows no stray escape or "(B"', () => {
  assert.equal(parseAnsiLine('\x1b[1mok\x1b(B\x1b[m done').plain, 'ok done');
});

test('cursor save/restore and keypad mode escapes are dropped, not printed', () => {
  assert.equal(parseAnsiLine('\x1b7saved\x1b8 x\x1b=\x1b>').plain, 'saved x');
});
