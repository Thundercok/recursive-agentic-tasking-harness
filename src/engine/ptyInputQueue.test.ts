import test from 'node:test';
import assert from 'node:assert/strict';
import { createPtyInputQueue } from './ptyInputQueue.ts';

test('createPtyInputQueue preserves strict FIFO order and coalesces bursts during in-flight POSTs', async () => {
  const sent: string[] = [];
  let inFlight = 0;
  let maxConcurrency = 0;

  const queue = createPtyInputQueue({
    sendChunk: async (chunk) => {
      inFlight += 1;
      maxConcurrency = Math.max(maxConcurrency, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      sent.push(chunk);
      inFlight -= 1;
    },
  });

  // Simulate rapid character-by-character typing of `wakeup\r`
  for (const ch of ['w', 'a', 'k', 'e', 'u', 'p', '\r']) {
    queue.enqueue(ch);
  }
  await queue.flush();

  assert.equal(maxConcurrency, 1);
  assert.equal(sent.join(''), 'wakeup\r');
  // First char starts immediately, remaining burst coalesces into a single follow-up POST
  assert.deepEqual(sent, ['w', 'akeup\r']);
});

test('createPtyInputQueue splits large pastes into sequential bounded chunks and honors reset()', async () => {
  const sent: string[] = [];
  const queue = createPtyInputQueue({
    maxChunkChars: 64,
    sendChunk: async (chunk) => {
      await new Promise((r) => setTimeout(r, 2));
      sent.push(chunk);
    },
  });

  const payload = 'A'.repeat(64) + 'B'.repeat(64) + 'C'.repeat(12);
  queue.enqueue(payload);
  await queue.flush();

  assert.deepEqual(sent, ['A'.repeat(64), 'B'.repeat(64), 'C'.repeat(12)]);

  // Verify reset clears unsent buffer cleanly when restarting a PTY session
  const afterReset: string[] = [];
  let releaseFirst!: () => void;
  const resetQueue = createPtyInputQueue({
    maxChunkChars: 64,
    sendChunk: async (chunk) => {
      afterReset.push(chunk);
      if (afterReset.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
    },
  });

  resetQueue.enqueue('first');
  resetQueue.enqueue('stale-after-restart');
  assert.ok(resetQueue.pendingLength() > 0);
  resetQueue.reset();
  assert.equal(resetQueue.pendingLength(), 0);
  releaseFirst();
  await resetQueue.flush();
  assert.deepEqual(afterReset, ['first']);
});
