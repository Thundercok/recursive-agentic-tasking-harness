import { apiFetch } from './apiToken';
import type { RepoGraphPayload } from './hexMap';

export interface RepoGraphState {
  /** The last map that was read; null until there is one. */
  graph: RepoGraphPayload | null;
  /** The last read did not work, so what is shown may be old. */
  failed: boolean;
}

export const usable = (graph: RepoGraphPayload | null): boolean => Boolean(graph?.available && graph.parts?.some((p) => p.files.length > 0));

/** What to draw. The sample is for looking at the app without a server; a real project is drawn from its files or not at all. */
export function shownGraph(state: RepoGraphState, live: boolean, sample: () => RepoGraphPayload | null): RepoGraphPayload | null {
  if (!live) return sample();
  return usable(state.graph) ? state.graph : null;
}

const EMPTY: RepoGraphState = { graph: null, failed: false };

/**
 * The map data of every project, read once at a time. A read takes seconds, and the chat list changes more often than
 * that: an answer that arrives is always kept and shown, never thrown away for a newer question.
 */
export function createRepoGraphSource(read: (project: string) => Promise<RepoGraphPayload | null>) {
  const states = new Map<string, RepoGraphState>();
  const watchers = new Map<string, Set<() => void>>();
  const reading = new Map<string, { again: boolean }>();

  const state = (project: string): RepoGraphState => states.get(project) ?? EMPTY;
  const set = (project: string, next: RepoGraphState) => {
    states.set(project, next);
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
    if (state(project).failed) set(project, { ...state(project), failed: false }); // trying again: say so
    void read(project)
      .then((graph) => {
        set(project, graph ? { graph, failed: false } : { ...state(project), failed: true });
      })
      .catch(() => set(project, { ...state(project), failed: true }))
      .finally(() => {
        reading.delete(project);
        if (turn.again) refresh(project);
      });
  };

  return {
    refresh,
    state,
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
