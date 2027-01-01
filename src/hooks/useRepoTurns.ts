import { useCallback, useEffect, useRef } from 'react';
import { apiFetch } from '../engine/apiToken';
import { TurnQueue } from '../engine/turnQueue';
import { readRepoTurn, WAITING_NOTE, type RepoTurnOutcome, type RepoTurnRequest, type RepoTurnView } from '../engine/repoTurn';

const DRAW_EVERY_MS = 250;
/** The error of a turn the user stopped. */
export const STOPPED = 'Stopped. What it already changed in the files stays.';

const listening = new Map<string, Set<AbortController>>();
// Serialize follow-ups within a chat in submission order. Other chats still run independently.
const queue = new TurnQueue();

/** Ends the turns of a chat that this page started: the server stops the agent once nobody listens. False when there is none. */
export function stopRepoTurns(chatId: string): boolean {
  const mine = listening.get(chatId);
  if (!mine?.size) return false;
  mine.forEach((ctl) => ctl.abort());
  return true;
}

/** Stops a chat that runs by itself, as one opened by another chat does, and all it opened. Returns the error, or "". */
export async function stopChatElsewhere(project: string, chatId: string): Promise<string> {
  try {
    const res = await apiFetch('/api/rat/turn/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, chatId }),
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; stopped?: number; error?: string } | null;
    if (res.ok && data?.stopped === 0) return 'Nothing was running in this chat any more.';
    return res.ok && data?.ok ? '' : data?.error || `It could not be stopped (${res.status}).`;
  } catch {
    return 'Could not reach the server.';
  }
}

/** Runs turns in the steps' own repos. Several may run; the server queues those that share a folder. */
export function useRepoTurns() {
  const running = useRef(0);

  // Leaving the page ends its turns on the server, so ask first
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (running.current > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, []);

  return useCallback(
    async (request: RepoTurnRequest, onView: (view: RepoTurnView) => void): Promise<RepoTurnOutcome> => {
      const ctl = new AbortController();
      const mine = listening.get(request.chatId) ?? new Set();
      listening.set(request.chatId, mine.add(ctl));
      const failed = (error: string): RepoTurnOutcome => ({ ok: false, saved: false, text: '', agent: '', note: '', error });
      running.current += 1;
      let drawnAt = 0;
      const key = JSON.stringify([request.project, request.chatId]);
      const { previous, release } = queue.reserve(key);
      try {
        if (previous) {
          onView({ text: '', agent: '', note: WAITING_NOTE });
          await previous;
        }
        if (ctl.signal.aborted) return failed(STOPPED);
        onView({ text: '', agent: '', note: 'Starting…' });
        const res = await apiFetch('/api/rat/turn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
          signal: ctl.signal,
        });
        if (!res.ok || !res.body) {
          const data = (await res.json().catch(() => null)) as { error?: string } | null;
          return failed(data?.error || `The turn could not start (${res.status}).`);
        }
        return await readRepoTurn(res.body, (view) => {
          const now = performance.now();
          if (now - drawnAt < DRAW_EVERY_MS) return;
          drawnAt = now;
          onView(view);
        });
      } catch {
        return failed(ctl.signal.aborted ? STOPPED : 'Could not reach the server.');
      } finally {
        release();
        mine.delete(ctl);
        if (!mine.size) listening.delete(request.chatId);
        running.current -= 1;
      }
    },
    []
  );
}
