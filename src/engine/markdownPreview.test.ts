import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseInlineMarkdown,
  parseMarkdownBlocks,
  sanitizeMarkdownHref,
} from './markdownPreview.ts';

describe('markdownPreview parser', () => {
  it('parses headings, lists, blockquotes, horizontal rules, and fenced code blocks', () => {
    const md = [
      '# Tiêu đề chính',
      '## Mục con',
      '',
      'Đoạn văn có **chữ đậm**, *chữ nghiêng*, và `code`.',
      '',
      '- Ý một',
      '- Ý hai',
      '',
      '1. Bước 1',
      '2. Bước 2',
      '',
      '> Trích dẫn trang 8',
      '',
      '---',
      '',
      '```ts',
      'const x = 42;',
      '```',
    ].join('\n');

    const blocks = parseMarkdownBlocks(md);
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['heading', 'heading', 'paragraph', 'ul', 'ol', 'blockquote', 'hr', 'code']
    );
    assert.equal(blocks[0].type === 'heading' && blocks[0].level, 1);
    assert.equal(blocks[1].type === 'heading' && blocks[1].level, 2);
    assert.equal(blocks[3].type === 'ul' && blocks[3].items.length, 2);
    assert.equal(blocks[4].type === 'ol' && blocks[4].items.length, 2);
    assert.equal(blocks[7].type === 'code' && blocks[7].content, 'const x = 42;');
  });

  it('sanitizes link URLs and blocks unsafe javascript: protocols', () => {
    assert.equal(sanitizeMarkdownHref('https://example.com/docs'), 'https://example.com/docs');
    assert.equal(sanitizeMarkdownHref('mailto:test@example.com'), 'mailto:test@example.com');
    assert.equal(sanitizeMarkdownHref('javascript:alert(1)'), null);
    assert.equal(sanitizeMarkdownHref('JaVaScRiPt:alert(1)'), null);
    assert.equal(sanitizeMarkdownHref('vbscript:msgbox(1)'), null);
    assert.equal(sanitizeMarkdownHref('data:text/html,<script>alert(1)</script>'), null);

    const safeTokens = parseInlineMarkdown('[Tài liệu](https://example.com) và [XSS](javascript:alert(1))');
    const linkTokens = safeTokens.filter((t) => t.type === 'link');
    assert.equal(linkTokens.length, 1);
    assert.equal(linkTokens[0].type === 'link' && linkTokens[0].href, 'https://example.com/');

    const fileTokens = parseInlineMarkdown('Nguồn: DSA_Graph_Notes.pdf và _nhấn mạnh_.');
    assert.equal(fileTokens.some((t) => t.type === 'text' && t.text.includes('DSA_Graph_Notes.pdf')), true);
    assert.equal(fileTokens.some((t) => t.type === 'italic' && t.text === 'nhấn mạnh'), true);
  });
});
