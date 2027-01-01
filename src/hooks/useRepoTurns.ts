import { useCallback, useEffect, useRef } from 'react';
import { apiFetch } from '../engine/apiToken';
import { readRepoTurn, type RepoTurnOutcome, type RepoTurnRequest, type RepoTurnView } from '../engine/repoTurn';

const DRAW_EVERY_MS = 250;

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
      const failed = (error: string): RepoTurnOutcome => ({ ok: false, saved: false, text: '', agent: '', note: '', error });
      running.current += 1;
      let drawnAt = 0;
      let steps = 0;
      try {
        const res = await apiFetch('/api/rat/turn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        });
        if (!res.ok || !res.body) {
          const data = (await res.json().catch(() => null)) as { error?: string } | null;
          return failed(data?.error || `The turn could not start (${res.status}).`);
        }
        return await readRepoTurn(res.body, (view) => {
          const now = performance.now();
          const stepped = (view.familySteps ?? 0) !== steps;
          if (now - drawnAt < DRAW_EVERY_MS && !stepped) return;
          steps = view.familySteps ?? 0;
          drawnAt = now;
          onView(view);
        });
      } catch {
        return failed('Could not reach the server.');
      } finally {
        running.current -= 1;
      }
    },
    []
  );
}
