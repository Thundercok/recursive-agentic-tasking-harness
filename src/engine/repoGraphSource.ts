import { apiFetch } from './apiToken';
import type { RepoGraphPayload } from './hexMap';

export interface RepoGraphState {
  graph: RepoGraphPayload | null;
}

const EMPTY: RepoGraphState = { graph: null };

/**
 * The map data of every project, read once at a time. A read takes seconds, and the chat list changes more often than
 * that: an answer that arrives is always kept and shown, never thrown away for a newer question.
 */
export function createRepoGraphSource(read: (project: string) => Promise<RepoGraphPayload | null>) {
  const states = new Map<string, RepoGraphState>();
  const watchers = new Map<string, Set<() => void>>();
  const reading = new Map<string, { again: boolean }>();

  const set = (project: string, state: RepoGraphState) => {
    states.set(project, state);
    watchers.get(project)?.forEach((tell) => tell());
  };

  const refresh = (project: string): void => {
    const now = reading.get(project);
    if (now) {
      now.again = true; // its files may have changed after this read began
      return;
    }
    const turn = { again: false };
    reading.set(project, turn);
    void read(project)
      .then((graph) => {
        if (graph) set(project, { graph });
      })
      .catch(() => {})
      .finally(() => {
        reading.delete(project);
        if (turn.again) refresh(project);
      });
  };

  return {
    refresh,
    state: (project: string): RepoGraphState => states.get(project) ?? EMPTY,
    watch(project: string, tell: () => void): () => void {
      const all = watchers.get(project) ?? new Set();
      watchers.set(project, all.add(tell));
      return () => all.delete(tell);
    },
  };
}

/** The one the app uses: shared by the Chats and the Files view. */
export const repoGraphs = createRepoGraphSource(async (project) => {
  const res = await apiFetch(`/api/rat/repo-graph?project=${encodeURIComponent(project)}`);
  return res.ok ? ((await res.json()) as RepoGraphPayload) : null;
});
