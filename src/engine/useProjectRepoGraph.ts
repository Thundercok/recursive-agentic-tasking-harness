import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { apiFetch } from './apiToken';
import type { RepoGraphPayload } from './hexMap';
import { repoGraphs, shownGraph, usable, type RepoGraphState } from './repoGraphSource';
import { getSampleRepoGraph } from './sampleRepoGraph';
import type { WorkNode } from './workGraph';

const explainedRequested = new Set<string>();

function projectVersionSignature(project: string, version: unknown): string {
  if (version === null || version === undefined) return '';
  if (typeof version === 'string' || typeof version === 'number' || typeof version === 'boolean') {
    return String(version);
  }
  if (typeof version === 'object') {
    const projects = (version as { projects?: unknown }).projects;
    if (Array.isArray(projects)) {
      const match = projects.find((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const p = entry as { project?: unknown; id?: unknown; name?: unknown };
        return p.project === project || p.id === project || p.name === project;
      }) as Record<string, unknown> | undefined;
      if (!match) return `missing:${projects.length}`;
      const touched = Array.isArray(match.touched) ? match.touched.join(',') : '';
      const rawItems = Array.isArray(match.chats)
        ? match.chats
        : Array.isArray(match.jobs)
          ? match.jobs
          : Array.isArray(match.steps)
            ? match.steps
            : [];
      const itemSig = rawItems
        .map((it) => {
          if (!it || typeof it !== 'object') return '';
          const o = it as { id?: unknown; status?: unknown; files?: unknown; fileCount?: unknown };
          const fCount = Array.isArray(o.files) ? o.files.length : Number(o.fileCount ?? 0) || 0;
          return `${String(o.id ?? '')}:${String(o.status ?? '')}:${fCount}`;
        })
        .join('|');
      return `${String(match.project ?? project)}|${touched}|${rawItems.length}|${itemSig}`;
    }
    try {
      return JSON.stringify(version);
    } catch {
      return '';
    }
  }
  return String(version);
}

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

  const versionSig = useMemo(() => projectVersionSignature(project, version), [project, version]);

  const live = useRepoGraphState(project);
  useEffect(() => {
    if (liveAvailable) repoGraphs.refresh(project);
  }, [liveAvailable, project, versionSig]);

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
