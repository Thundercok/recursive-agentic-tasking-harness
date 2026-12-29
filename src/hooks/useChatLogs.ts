import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { endedCopies } from '../engine/chatLog';
import type { TurnSetup } from '../engine/turnSetup';
import type { ChatHealth } from '../engine/usage';
import type { RawLogEntry, WorkNode } from '../engine/workGraph';

export interface MadeFile {
  path: string;
  name: string;
  bytes: number;
}

export interface ChatLog {
  messages: RawLogEntry[];
  latestDiff?: string;
  health?: ChatHealth | null;
  setup?: TurnSetup | null;
  /** Every run of the chat, as the agents reported it. */
  tokens?: number | null;
  /** Files the agent made that no diff shows. */
  made?: MadeFile[];
  /** The first read is on its way. A later read keeps what is there. */
  loading?: boolean;
}

/** A chat may go on in a terminal: one that is opened again after this long is read again, behind what is shown. */
const FRESH_MS = 5000;

/**
 * RAT's saved chats, read when they are needed (0 tokens). `nodes` are all steps: when the desk's own copy of a turn goes
 * away, the turn is saved, and its chat is read again; `kept` holds the copy until then.
 */
export function useChatLogs(live: boolean, nodes: readonly WorkNode[]) {
  const [logs, setLogs] = useState<Record<string, ChatLog>>({});
  const [kept, setKept] = useState<Record<string, readonly RawLogEntry[]>>({});
  const readAt = useRef<Record<string, number>>({});
  const reading = useRef<Record<string, Promise<void>>>({});

  const read = useCallback((id: string, repoId: string): Promise<void> => {
    const go = async () => {
      setLogs((prev) => (prev[id] ? prev : { ...prev, [id]: { messages: [], loading: true } }));
      try {
        const res = await apiFetch(`/api/rat/chat?project=${encodeURIComponent(repoId)}&chatId=${encodeURIComponent(id)}`);
        const data = res.ok ? ((await res.json()) as Partial<ChatLog> & { available?: boolean }) : {};
        const messages = data.available && Array.isArray(data.messages) ? data.messages : null;
        setLogs((prev) => ({
          ...prev,
          // What is there stays when a later read finds nothing
          [id]: messages
            ? { messages, latestDiff: data.latestDiff || undefined, health: data.health ?? null, setup: data.setup ?? null, tokens: data.tokens ?? null, made: data.made ?? [] }
            : { ...(prev[id] ?? { messages: [] }), loading: false },
        }));
      } catch {
        setLogs((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { messages: [] }), loading: false } }));
      } finally {
        readAt.current[id] = performance.now();
      }
    };
    // One after the other: a read that began before a turn was saved does not hold it
    const mine = (reading.current[id] ?? Promise.resolve()).then(go);
    reading.current[id] = mine;
    return mine;
  }, []);

  /** Reads the chat of a step, unless that was done just now. */
  const load = useCallback(
    (node: WorkNode, maxAgeMs = FRESH_MS): void => {
      if (!live || node.isCollapsedStack || node.status === 'pinned') return;
      const at = readAt.current[node.id];
      if (at === undefined ? node.id in reading.current : performance.now() - at < maxAgeMs) return;
      void read(node.id, node.repoId);
    },
    [live, read]
  );

  const copies = useRef<ReadonlyMap<string, readonly RawLogEntry[]>>(new Map());
  useLayoutEffect(() => {
    const now = new Map(nodes.filter((n) => n.logIsCopy && n.rawLog?.length).map((n) => [n.id, n.rawLog!]));
    const ended = endedCopies(copies.current, now);
    copies.current = now;
    for (const [id, log] of ended) {
      const node = nodes.find((n) => n.id === id);
      if (!node || !live) continue;
      setKept((prev) => ({ ...prev, [id]: log }));
      void read(id, node.repoId).then(() => setKept(({ [id]: _read, ...rest }) => rest));
    }
  }, [live, nodes, read]);

  return { logs, kept, load };
}
