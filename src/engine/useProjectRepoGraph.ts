import { useEffect, useRef, useState } from 'react';
import { apiFetch } from './apiToken';
import type { RepoGraphPayload } from './hexMap';
import { getSampleRepoGraph } from './sampleRepoGraph';
import type { WorkNode } from './workGraph';

/** Shared in-memory cache so switching between Chats and Files opens instantaneously. */
const graphCache = new Map<string, RepoGraphPayload>();
const explainedRequested = new Set<string>();

export interface UseProjectRepoGraphOptions {
  project: string;
  version?: unknown;
  chats: ReadonlyArray<{ node: WorkNode; pastKey?: string }>;
  liveAvailable?: boolean;
  /** When true, fires the one-time LLM part-explainer endpoint if live graph is unexplained. */
  explain?: boolean;
  onReady?: (ready: boolean) => void;
}

export function useProjectRepoGraph({
  project,
  version,
  chats,
  liveAvailable = true,
  explain = false,
  onReady,
}: UseProjectRepoGraphOptions): RepoGraphPayload | null {
  const [graph, setGraph] = useState<RepoGraphPayload | null>(
    () => graphCache.get(project) ?? (!liveAvailable ? getSampleRepoGraph(project, chats) : null)
  );
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    let gone = false;
    const applyStubFallback = () => {
      const stub = getSampleRepoGraph(project, chats);
      if (stub) {
        // Do NOT cache stub fallbacks in graphCache so real live graphs replace them cleanly once loaded
        setGraph(stub);
        onReadyRef.current?.(true);
      } else if (!graphCache.has(project)) {
        setGraph(null);
        onReadyRef.current?.(false);
      }
    };

    if (!liveAvailable) {
      applyStubFallback();
      return () => {
        gone = true;
      };
    }

    const cached = graphCache.get(project);
    if (cached) setGraph(cached);

    const url = `/api/rat/repo-graph?project=${encodeURIComponent(project)}`;
    const read = async (): Promise<RepoGraphPayload | null> => {
      const res = await apiFetch(url);
      return res.ok ? ((await res.json()) as RepoGraphPayload) : null;
    };

    void (async () => {
      try {
        const got = await read();
        if (gone) return;
        const usable = Boolean(got?.available && got.parts?.some((p) => p.files.length > 0));
        if (!usable) {
          applyStubFallback();
          return;
        }
        graphCache.set(project, got!);
        setGraph(got);
        onReadyRef.current?.(true);

        if (!explain || got!.explained || explainedRequested.has(project)) return;
        explainedRequested.add(project);
        const said = await apiFetch('/api/rat/repo-graph/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ project, language: navigator.language || 'en' }),
        });
        const again = said.ok ? await read() : null;
        if (again?.available) {
          graphCache.set(project, again);
          if (!gone) setGraph(again);
        }
      } catch {
        if (!gone) applyStubFallback();
      }
    })();

    return () => {
      gone = true;
    };
  }, [chats, explain, liveAvailable, project, version]);

  return graph;
}
