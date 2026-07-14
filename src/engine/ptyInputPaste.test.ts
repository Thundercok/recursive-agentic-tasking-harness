import test from 'node:test';
import assert from 'node:assert/strict';
import { PTY_MAX_INPUT_BYTES, createPtyInputQueue, splitPtyInputByBytes } from './ptyInputQueue.ts';

const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

test('HTTP input queue keeps every POST within the server 8 KB limit for multi-byte pastes', async () => {
  const sent: string[] = [];
  const queue = createPtyInputQueue({
    maxChunkChars: 4096,
    sendChunk: async (chunk) => {
      sent.push(chunk);
    },
  });
  const paste = `: ${'ế'.repeat(5000)}; echo HTTP_VI_OK\r`;
  queue.enqueue(paste);
  await queue.flush();
  assert.equal(sent.join(''), paste);
  for (const chunk of sent) assert.ok(bytes(chunk) <= PTY_MAX_INPUT_BYTES, `chunk of ${bytes(chunk)} bytes`);
});

test('splitPtyInputByBytes cuts a large paste into in-order pieces of at most 8 KB without splitting characters', () => {
  const paste = `${Array.from({ length: 85 }, (_, i) => `: line ${i} ${'x'.repeat(90)}\r`).join('')}🦀 ${'ế'.repeat(3000)} 🦀\r`;
  const pieces = splitPtyInputByBytes(paste, PTY_MAX_INPUT_BYTES);
  assert.ok(pieces.length > 1);
  assert.equal(pieces.join(''), paste);
  for (const p of pieces) {
    assert.ok(bytes(p) <= PTY_MAX_INPUT_BYTES);
    assert.equal(p.includes('�'), false);
    assert.equal(Buffer.from(p, 'utf8').toString('utf8'), p, 'no lone surrogate at a piece edge');
  }
  assert.deepEqual(splitPtyInputByBytes('ls\r', PTY_MAX_INPUT_BYTES), ['ls\r']);
});
