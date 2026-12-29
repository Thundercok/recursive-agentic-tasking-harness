import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { apiFetch } from './apiToken';
import type { RepoGraphPayload } from './hexMap';
import { repoGraphs, shownGraph, usable, type RepoGraphState } from './repoGraphSource';
import { getSampleRepoGraph } from './sampleRepoGraph';
import type { WorkNode } from './workGraph';

const explainedRequested = new Set<string>();

export interface UseProjectRepoGraphOptions {
  project: string;
  /** Changes when a turn ended or the list was read again: the files may have changed. */
  version?: unknown;
  chats: ReadonlyArray<{ node: WorkNode; pastKey?: string }>;
  liveAvailable?: boolean;
  /** When true, fires the one-time LLM part-explainer endpoint if live graph is unexplained. */
  explain?: boolean;
  onReady?: (ready: boolean) => void;
}

/** How reading a project's files goes, for saying so where the map would be. */
export function useRepoGraphState(project: string): RepoGraphState {
  return useSyncExternalStore(
    useCallback((tell) => repoGraphs.watch(project, tell), [project]),
    () => repoGraphs.state(project)
  );
}

export function useProjectRepoGraph({
  project,
  version,
  chats,
  liveAvailable = true,
  explain = false,
  onReady,
}: UseProjectRepoGraphOptions): RepoGraphPayload | null {
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const live = useRepoGraphState(project);
  useEffect(() => {
    if (liveAvailable) repoGraphs.refresh(project);
  }, [liveAvailable, project, version]);

  const sample = useMemo(() => (liveAvailable ? null : getSampleRepoGraph(project, chats)), [chats, liveAvailable, project]);
  const graph = shownGraph(live, liveAvailable, () => sample);

  const answered = !liveAvailable || live.graph !== null;
  useEffect(() => {
    if (answered) onReadyRef.current?.(graph !== null);
  }, [answered, graph]);

  const unexplained = liveAvailable && usable(live.graph) && !live.graph?.explained;
  useEffect(() => {
    if (!explain || !unexplained || explainedRequested.has(project)) return;
    explainedRequested.add(project); // once for each project: the answer is kept beside the chats
    void apiFetch('/api/rat/repo-graph/explain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, language: navigator.language || 'en' }),
    })
      .then((said) => {
        if (said.ok) repoGraphs.refresh(project);
      })
      .catch(() => {});
  }, [explain, project, unexplained]);

  return graph;
}
