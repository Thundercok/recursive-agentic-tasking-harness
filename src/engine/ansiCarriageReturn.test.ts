import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseAnsiLine, parseAnsiText } from './ansiRenderer.ts';

describe('ANSI renderer carriage returns', () => {
  it('a line ending in \\r keeps its text', () => {
    assert.equal(parseAnsiLine('ok\r').plain, 'ok');
    assert.deepEqual(parseAnsiText('Build done\r\r\nnext').map((l) => l.plain), ['Build done', 'next']);
  });

  it('a colour set before a \\r overwrite still applies to the visible text', () => {
    const { spans, plain } = parseAnsiLine('\x1b[32m[##  ] 50%\r[####] 100%');
    assert.equal(plain, '[####] 100%');
    assert.notEqual(spans[0].fg, null);
  });
});

describe('ANSI renderer colon colours', () => {
  it('38:2::R:G:B (ITU form with an empty colour space) colours the text', () => {
    const a = parseAnsiLine('\x1b[38:2::255:0:0mred').spans[0];
    const b = parseAnsiLine('\x1b[38;2;255;0;0mred').spans[0];
    assert.notEqual(a.fg, null);
    assert.equal(a.fg, b.fg);
  });
});
