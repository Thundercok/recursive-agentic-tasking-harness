import test from 'node:test';
import assert from 'node:assert/strict';
import { splitTextIntoPages } from './pdfParser.ts';

test('a text file with no blank lines is split into pages, not kept as one 68k-character page', () => {
  const text = 'line of a log without blank lines\n'.repeat(2000);
  const pages = splitTextIntoPages(text);
  assert.ok(pages.length > 10, `got ${pages.length} page(s)`);
  assert.ok(pages.every((p) => p.text.length <= 3000), 'every page fits a Q&A passage');
  assert.deepEqual(pages.map((p) => p.pageNumber), pages.map((_, i) => i + 1));
  assert.equal(pages.map((p) => p.text).join('\n').replace(/\s+/g, ''), text.replace(/\s+/g, ''));
});

test('a long Markdown section is split too, and its parts keep the section heading', () => {
  const md = `# Intro\n${'word '.repeat(10000)}\n# Usage\nshort`;
  const pages = splitTextIntoPages(md);
  assert.ok(pages.every((p) => p.text.length <= 3000));
  assert.ok(pages.filter((p) => p.heading?.startsWith('Intro')).length > 1);
  assert.equal(pages.at(-1)?.heading, 'Usage');
  assert.equal(pages.at(-1)?.text, 'short');
});

test('short documents keep their pages as before', () => {
  assert.deepEqual(splitTextIntoPages('# A\nalpha\n# B\nbeta').map((p) => [p.heading, p.text]), [
    ['A', 'alpha'],
    ['B', 'beta'],
  ]);
});
