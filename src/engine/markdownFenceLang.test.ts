import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdownBlocks } from './markdownPreview.ts';

describe('markdownPreview fences the regex used to reject', () => {
  it('a ```c# fence is one code block (it used to hang the tab)', () => {
    const blocks = parseMarkdownBlocks('Here:\n```c#\nvar x = 1;\n```\nDone.');
    assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'code', 'paragraph']);
    const code = blocks[1] as { type: 'code'; language: string; content: string };
    assert.equal(code.language, 'c#');
    assert.equal(code.content, 'var x = 1;');
  });

  it('``` js with a space and a 4-backtick fence holding ``` parse', () => {
    const spaced = parseMarkdownBlocks('``` js\nlet a = 1;\n```');
    assert.equal(spaced.length, 1);
    assert.equal((spaced[0] as { language: string }).language, 'js');
    const quad = parseMarkdownBlocks('````md\n```js\ninner\n```\n````\nafter');
    assert.equal(quad[0].type, 'code');
    assert.equal((quad[0] as { content: string }).content, '```js\ninner\n```');
    assert.equal(quad[1].type, 'paragraph');
  });

  it('a line starting with ``` that is not a fence still advances', () => {
    const blocks = parseMarkdownBlocks('```inline` code at line start\nnext');
    assert.ok(blocks.length >= 1);
  });
});
