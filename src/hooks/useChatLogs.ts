import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { endedCopies, prependOlderPage, withOlderPages } from '../engine/chatLog';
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
  /** Every run of the chat, as the agents reported it (the whole chat, not only the turns shown). */
  tokens?: number | null;
  /** Turns in the whole chat. */
  turnCount?: number | null;
  /** The place in the chat of the first turn shown: that many older turns are not read yet. */
  firstTurn?: number | null;
  /** An older page is on its way. */
  loadingOlder?: boolean;
  /** Files the agent made that no diff shows. */
  made?: MadeFile[];
  /** The first read is on its way. A later read keeps what is there. */
  loading?: boolean;
}

/** A chat may go on in a terminal: one that is opened again after this long is read again, behind what is shown. */
const FRESH_MS = 5000;

function chatLogSignature(log: ChatLog): string {
  const last = log.messages[log.messages.length - 1];
  const madeSig = log.made ? log.made.map((f) => `${f.path}:${f.bytes}`).join(',') : '';
  const h = log.health;
  const healthSig = h ? `${h.level}:${h.verdict}:${h.memoryPct ?? ''}:${h.onTrackPct}` : '';
  const s = log.setup;
  const setupSig = s ? `${s.agent}:${s.model ?? ''}:${s.mode}:${s.effort}` : '';
  return `${log.messages.length}|${last?.id ?? ''}|${last?.content.length ?? 0}|${log.latestDiff?.length ?? 0}|${log.tokens ?? ''}|${madeSig}|${healthSig}|${setupSig}`;
}

/**
 * RAT's saved chats, read when they are needed (0 tokens). `nodes` are all steps: when the desk's own copy of a turn goes
 * away, the turn is saved, and its chat is read again; `kept` holds the copy until then.
 */
export function useChatLogs(live: boolean, nodes: readonly WorkNode[]) {
  const [logs, setLogs] = useState<Record<string, ChatLog>>({});
  const [kept, setKept] = useState<Record<string, readonly RawLogEntry[]>>({});
  const readAt = useRef<Record<string, number>>({});
  const reading = useRef<Record<string, Promise<void>>>({});
  const logSigRef = useRef<Record<string, string>>({});

  const read = useCallback((id: string, repoId: string): Promise<void> => {
    const go = async () => {
      setLogs((prev) => (prev[id] ? prev : { ...prev, [id]: { messages: [], loading: true } }));
      try {
        const res = await apiFetch(
          `/api/rat/chat?project=${encodeURIComponent(repoId)}&chatId=${encodeURIComponent(id)}`
        );
        const data = res.ok ? ((await res.json()) as Partial<ChatLog> & { available?: boolean }) : {};
        const messages = data.available && Array.isArray(data.messages) ? data.messages : null;
        if (messages) {
          const nextLog: ChatLog = {
            messages,
            latestDiff: data.latestDiff || undefined,
            health: data.health ?? null,
            setup: data.setup ?? null,
            tokens: data.tokens ?? null,
            made: data.made ?? [],
            turnCount: data.turnCount ?? null,
            firstTurn: data.firstTurn ?? null,
          };
          const sig = chatLogSignature(nextLog);
          setLogs((prev) => {
            const cur = prev[id];
            if (cur && !cur.loading && logSigRef.current[id] === sig) {
              return prev;
            }
            logSigRef.current[id] = sig;
            // Older turns the user opened stay in front of the last page.
            const merged = withOlderPages(cur, nextLog);
            return { ...prev, [id]: { ...nextLog, messages: [...merged.messages], firstTurn: merged.firstTurn } };
          });
        } else {
          setLogs((prev) => {
            const cur = prev[id];
            if (cur && !cur.loading) return prev;
            return { ...prev, [id]: { ...(cur ?? { messages: [] }), loading: false } };
          });
        }
      } catch {
        setLogs((prev) => {
          const cur = prev[id];
          if (cur && !cur.loading) return prev;
          return { ...prev, [id]: { ...(cur ?? { messages: [] }), loading: false } };
        });
      } finally {
        readAt.current[id] = performance.now();
      }
    };
    // One after the other: a read that began before a turn was saved does not hold it
    const mine = (reading.current[id] ?? Promise.resolve()).then(go);
    reading.current[id] = mine;
    return mine;
  }, []);

  const logsRef = useRef(logs);
  logsRef.current = logs;

  /** Reads the 40 turns before the first one shown (a long chat's "older turns"). */
  const loadOlder = useCallback((id: string, repoId: string): Promise<void> => {
    const go = async () => {
      const cur = logsRef.current[id];
      const first = cur?.firstTurn;
      if (!cur || cur.loading || cur.loadingOlder || typeof first !== 'number' || first <= 0) return;
      setLogs((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], loadingOlder: true } } : prev));
      let older: { messages: RawLogEntry[]; firstTurn: number } | null = null;
      try {
        const res = await apiFetch(
          `/api/rat/chat?project=${encodeURIComponent(repoId)}&chatId=${encodeURIComponent(id)}&before=${first}`
        );
        const data = res.ok ? ((await res.json()) as Partial<ChatLog> & { available?: boolean }) : {};
        if (data.available && Array.isArray(data.messages) && typeof data.firstTurn === 'number') {
          older = { messages: data.messages, firstTurn: data.firstTurn };
        }
      } catch {
        older = null;
      }
      setLogs((prev) => {
        const now = prev[id];
        if (!now) return prev;
        // The chat was read again meanwhile and starts elsewhere: this page no longer fits in front of it.
        if (!older || now.firstTurn !== first) return { ...prev, [id]: { ...now, loadingOlder: false } };
        return {
          ...prev,
          [id]: {
            ...now,
            messages: [...prependOlderPage(now.messages, first, older.messages)],
            firstTurn: older.firstTurn,
            loadingOlder: false,
          },
        };
      });
    };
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
    let now: Map<string, readonly RawLogEntry[]> | null = null;
    for (const n of nodes) {
      if (n.logIsCopy && n.rawLog?.length) {
        if (!now) now = new Map();
        now.set(n.id, n.rawLog);
      }
    }
    if (!now && copies.current.size === 0) return;
    const activeNow = now ?? new Map<string, readonly RawLogEntry[]>();
    const ended = endedCopies(copies.current, activeNow);
    copies.current = activeNow;
    for (const [id, log] of ended) {
      const node = nodes.find((n) => n.id === id);
      if (!node || !live) continue;
      setKept((prev) => ({ ...prev, [id]: log }));
      void read(id, node.repoId).then(() =>
        setKept((prev) => {
          if (!(id in prev)) return prev;
          const { [id]: _read, ...rest } = prev;
          return rest;
        })
      );
    }
  }, [live, nodes, read]);

  return { logs, kept, load, loadOlder, read };
}
