import test from 'node:test';
import assert from 'node:assert/strict';
import { createPtyInputQueue } from './ptyInputQueue.ts';

test('a paste with an emoji right at the 4096-character chunk edge is not split into two broken halves', async () => {
  const sent: string[] = [];
  const queue = createPtyInputQueue({ sendChunk: async (c) => void sent.push(c) });
  queue.enqueue('a'.repeat(4095) + '😀 done');
  await queue.flush();
  assert.equal(sent.join(''), 'a'.repeat(4095) + '😀 done');
  for (const chunk of sent) {
    assert.doesNotMatch(chunk, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, 'every chunk is valid UTF-16');
  }
});
