export interface PtyInputQueueOptions {
  sendChunk: (chunk: string) => Promise<void>;
  maxChunkChars?: number;
  /** Server-side cap per input message (UTF-8 bytes); larger messages are rejected. */
  maxChunkBytes?: number;
}

/** The dev terminal server rejects any single input message over this many UTF-8 bytes. */
export const PTY_MAX_INPUT_BYTES = 8 * 1024;

function utf8Len(codePoint: number): number {
  return codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
}

/** Length (in UTF-16 units) of the longest prefix of `data` that fits in `maxBytes` UTF-8 bytes, never splitting a character. */
function utf8PrefixLength(data: string, maxBytes: number): number {
  let used = 0;
  let i = 0;
  while (i < data.length) {
    const cp = data.codePointAt(i)!;
    const size = utf8Len(cp);
    if (used + size > maxBytes) break;
    used += size;
    i += cp > 0xffff ? 2 : 1;
  }
  return i;
}

/** Splits input into in-order pieces of at most `maxBytes` UTF-8 bytes each, so a big paste is not rejected whole. */
export function splitPtyInputByBytes(data: string, maxBytes: number = PTY_MAX_INPUT_BYTES): string[] {
  const safeMax = Math.max(4, Math.floor(maxBytes));
  const pieces: string[] = [];
  let rest = data;
  while (rest.length > 0) {
    const len = utf8PrefixLength(rest, safeMax);
    pieces.push(rest.slice(0, len));
    rest = rest.slice(len);
  }
  return pieces;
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
  maxChunkBytes = PTY_MAX_INPUT_BYTES,
}: PtyInputQueueOptions): PtyInputQueue {
  const safeMax = Math.max(64, Math.floor(maxChunkChars));
  const safeMaxBytes = Math.max(4, Math.floor(maxChunkBytes));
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
          // Cap by characters, then by UTF-8 bytes: 4096 multi-byte characters can exceed the server's 8 KB limit.
          let charCut = Math.min(safeMax, buffer.length);
          // Do not end a chunk on the first half of a surrogate pair (an emoji at the 4096 edge).
          const last = buffer.charCodeAt(charCut - 1);
          if (charCut < buffer.length && last >= 0xd800 && last <= 0xdbff) charCut -= 1;
          const byChars = buffer.slice(0, charCut);
          const chunk = byChars.slice(0, utf8PrefixLength(byChars, safeMaxBytes));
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
