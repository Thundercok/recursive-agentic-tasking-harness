import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compressLogOutput, extractCodeSymbols } from './tokenDiet.ts';

const spans = (src: string, lang: 'typescript' | 'rust') =>
  extractCodeSymbols(src, lang).map((s) => [s.qualname, s.startLine, s.endLine]);

describe('Web Desk slicer edge cases (the Python slicer already handles these)', () => {
  it('a TS function with destructured params spans its whole body', () => {
    const src = [
      'export function render({ title, body }: Props) {',
      '  const x = 1;',
      '  return x;',
      '}',
      'export function other() {',
      '  return 2;',
      '}',
    ].join('\n');
    assert.deepEqual(spans(src, 'typescript'), [['render', 1, 4], ['other', 5, 7]]);
  });

  it('a multi-line template literal with a { does not end or swallow functions', () => {
    const src = [
      'export function tpl() {',
      '  const css = `',
      '  .x {',
      '  `;',
      '  return css;',
      '}',
      'export function after() {',
      '  return 1;',
      '}',
    ].join('\n');
    assert.deepEqual(spans(src, 'typescript'), [['tpl', 1, 6], ['after', 7, 9]]);
  });

  it("Rust lifetimes ('a) are not read as char literals", () => {
    const src = [
      "pub fn first<'a>(s: &'a str) -> &'a str {",
      '    let n = 1;',
      "    let c = '{';",
      '    &s[..n]',
      '}',
      'pub fn second() -> u8 {',
      '    2',
      '}',
    ].join('\n');
    assert.deepEqual(spans(src, 'rust'), [['first', 1, 5], ['second', 6, 8]]);
  });
});

describe('Web Desk log compressor', () => {
  it('collapses progress lines that differ only in N%', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 40; i += 1) lines.push(`Progress: ${i * 2}% of model shards resolved`);
    lines.push('error: build failed');
    const out = compressLogOutput(lines.join('\n'), { maxLines: 200 });
    assert.equal(out.collapsedRepeats, 39);
    assert.ok(out.text.includes('error: build failed'));
  });
});
