export interface PtyInputQueueOptions {
  sendChunk: (chunk: string) => Promise<void>;
  maxChunkChars?: number;
}

export interface PtyInputQueue {
  enqueue: (data: string) => void;
  reset: () => void;
  flush: () => Promise<void>;
  pendingLength: () => number;
}

/**
 * Strict FIFO ordered input queue with micro-coalescing for PTY keystrokes.
 * Guarantees that rapid typing (e.g. `wakeup\r`) and multi-line pastes arrive at
 * the PTY server in exact character order even over HTTP POST transport.
 */
export function createPtyInputQueue({
  sendChunk,
  maxChunkChars = 4096,
}: PtyInputQueueOptions): PtyInputQueue {
  const safeMax = Math.max(64, Math.floor(maxChunkChars));
  let buffer = '';
  let draining = false;
  let generation = 0;
  let drainPromise: Promise<void> | null = null;

  const startDrain = () => {
    if (draining) return;
    draining = true;
    const myGen = generation;

    drainPromise = (async () => {
      try {
        while (myGen === generation && buffer.length > 0) {
          const chunk = buffer.slice(0, safeMax);
          buffer = buffer.slice(chunk.length);
          try {
            await sendChunk(chunk);
          } catch {
            // Keep draining subsequent chunks so a transient network hiccup doesn't wedge input
          }
        }
      } finally {
        if (myGen === generation) {
          draining = false;
          drainPromise = null;
          if (buffer.length > 0) {
            startDrain();
          }
        }
      }
    })();
  };

  return {
    enqueue(data: string) {
      if (!data) return;
      buffer += data;
      startDrain();
    },
    reset() {
      generation += 1;
      buffer = '';
      draining = false;
      drainPromise = null;
    },
    async flush() {
      while (drainPromise) {
        await drainPromise;
      }
    },
    pendingLength() {
      return buffer.length;
    },
  };
}
