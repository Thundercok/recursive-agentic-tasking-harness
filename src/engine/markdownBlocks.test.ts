import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdownBlocks } from './markdownPreview.ts';

test('#### to ###### headings render as headings, not as "####" text', () => {
  const blocks = parseMarkdownBlocks('#### Step details\n\n###### tiny');
  assert.deepEqual(
    blocks.map((b) => (b.type === 'heading' ? `h${b.level}` : b.type)),
    ['h4', 'h6']
  );
});

test('a numbered list split by a code block keeps counting from its first number', () => {
  const blocks = parseMarkdownBlocks('1. install\n\n```sh\nnpm i\n```\n\n2. run\n3. test');
  const lists = blocks.filter((b) => b.type === 'ol');
  assert.equal(lists.length, 2);
  assert.equal(lists[0].type === 'ol' && lists[0].start, 1);
  assert.equal(lists[1].type === 'ol' && lists[1].start, 2);
});
