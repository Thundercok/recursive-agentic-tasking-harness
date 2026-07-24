import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readJsonBody } from '../engine/httpJson';
import { buildUnifiedRuns, type UnifiedRunItem } from '../engine/runsModel';
import { findSampleGraph, SAMPLE_GRAPHS } from '../engine/sampleGraphs';
import {
  LIVE,
  type TreeData,
  type TreeEvent,
  type TreeSummary,
} from '../engine/treeView';
import type { WorkspaceConversation } from '../engine/workspaceStore';

export interface AnswerNeedsYouResult {
  ok: boolean;
  error?: string;
}

export interface UseRunsResult {
  runs: UnifiedRunItem[];
  selectedRunId: string | null;
  selectRun: (id: string | null) => void;
  selectedRun: UnifiedRunItem | null;
  selectedTree: TreeData | null;
  selectedEvents: TreeEvent[];
  loadingTree: boolean;
  authRequired: boolean;
  coreOffline: boolean;
  coreErrorDetail: string;
  showSample: boolean;
  openSample: () => void;
  closeSample: () => void;
  answerNeedsYou: (nodeId: string, answer: string) => Promise<AnswerNeedsYouResult>;
  refreshTrees: () => void;
}

export function useRuns({
  conversations,
  activeProjectId,
  runningConversationId,
}: {
  conversations: WorkspaceConversation[];
  activeProjectId: string;
  runningConversationId: string | null;
}): UseRunsResult {
  const [realSummaries, setRealSummaries] = useState<TreeSummary[]>([]);
  const [authRequired, setAuthRequired] = useState(false);
  const [coreOffline, setCoreOffline] = useState(false);
  const [coreErrorDetail, setCoreErrorDetail] = useState('');
  const [showSample, setShowSample] = useState(false);
  const [sampleOverride, setSampleOverride] = useState<{
    tree: TreeData;
    events: TreeEvent[];
  } | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [loadedTree, setLoadedTree] = useState<TreeData | null>(null);
  const [loadedEvents, setLoadedEvents] = useState<TreeEvent[]>([]);
  const [loadingTree, setLoadingTree] = useState(false);
  const userChoseRunRef = useRef(false);

  const sampleRecord = SAMPLE_GRAPHS[0];
  const activeSampleTree = sampleOverride?.tree ?? sampleRecord.tree;
  const activeSampleEvents = sampleOverride?.events ?? sampleRecord.events;

  const fetchTreeList = useCallback(async () => {
    try {
      const resp = await fetch('/api/rat-core/trees');
      const body = await readJsonBody<{
        available?: boolean;
        reason?: string;
        trees?: TreeSummary[];
      }>(resp);
      if (resp.status === 401) {
        setAuthRequired(true);
        setCoreOffline(false);
        setCoreErrorDetail('');
        return;
      }
      setAuthRequired(false);
      if (!resp.ok || !body) {
        setCoreOffline(true);
        setCoreErrorDetail(`HTTP ${resp.status} from /api/rat-core/trees`);
        return;
      }
      setRealSummaries(body.trees ?? []);
      const offline = body.available === false;
      setCoreOffline(offline);
      setCoreErrorDetail(offline ? body.reason || 'Python rat core is not available.' : '');
    } catch (err) {
      setCoreOffline(true);
      setCoreErrorDetail(err instanceof Error ? err.message : 'Unable to reach /api/rat-core/trees');
    }
  }, []);

  useEffect(() => {
    void fetchTreeList();
    const timer = window.setInterval(() => void fetchTreeList(), 10000);
    return () => window.clearInterval(timer);
  }, [fetchTreeList]);

  const runs = useMemo(
    () =>
      buildUnifiedRuns({
        realTrees: realSummaries,
        conversations,
        activeProjectId,
        runningConversationId,
        sampleTree: showSample ? activeSampleTree : null,
      }),
    [
      activeProjectId,
      activeSampleTree,
      conversations,
      realSummaries,
      runningConversationId,
      showSample,
    ]
  );

  // Auto-select the top run on initial load if runs exist and user hasn't explicitly chosen one
  useEffect(() => {
    if (runs.length === 0) {
      if (selectedRunId !== null) setSelectedRunId(null);
      return;
    }
    if (selectedRunId && runs.some((r) => r.id === selectedRunId)) {
      return;
    }
    if (!userChoseRunRef.current) {
      setSelectedRunId(runs[0].id);
    }
  }, [runs, selectedRunId]);

  const selectedRun = useMemo(
    () => (selectedRunId ? runs.find((r) => r.id === selectedRunId) ?? null : null),
    [runs, selectedRunId]
  );

  // Poll full tree data AND events when a real saved tree run is selected
  useEffect(() => {
    if (!selectedRun || selectedRun.kind !== 'tree' || !selectedRun.treeId) {
      setLoadedTree(null);
      setLoadedEvents([]);
      setLoadingTree(false);
      return;
    }

    const treeId = selectedRun.treeId;
    let cancelled = false;
    let timer = 0;
    setLoadingTree(true);

    const poll = async () => {
      try {
        const resp = await fetch(`/api/rat-core/trees/${treeId}`);
        const body = await readJsonBody<{
          ok: boolean;
          tree?: TreeData;
          events?: TreeEvent[];
        }>(resp);
        if (cancelled) return;
        setLoadingTree(false);
        if (body?.ok && body.tree) {
          setLoadedTree(body.tree);
          setLoadedEvents(Array.isArray(body.events) ? body.events : []);
          if (LIVE.has(body.tree.status)) {
            timer = window.setTimeout(() => void poll(), 1500);
          }
        }
      } catch {
        if (!cancelled) {
          setLoadingTree(false);
          timer = window.setTimeout(() => void poll(), 3500);
        }
      }
    };

    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [selectedRun]);

  const selectRun = useCallback((id: string | null) => {
    userChoseRunRef.current = true;
    setSelectedRunId(id);
  }, []);

  const openSample = useCallback(() => {
    userChoseRunRef.current = true;
    setShowSample(true);
    setSelectedRunId(`sample:${sampleRecord.summary.id}`);
  }, [sampleRecord.summary.id]);

  const closeSample = useCallback(() => {
    setShowSample(false);
    setSampleOverride(null);
    setSelectedRunId((prev) => (prev?.startsWith('sample:') ? null : prev));
  }, []);

  const answerNeedsYou = useCallback(
    async (nodeId: string, rawAnswer: string): Promise<AnswerNeedsYouResult> => {
      const answer = rawAnswer.trim();
      if (!answer) {
        return { ok: false, error: 'Type an answer first.' };
      }
      if (!selectedRun) {
        return { ok: false, error: 'No run selected.' };
      }

      if (selectedRun.kind === 'sample') {
        const baseTree = activeSampleTree;
        const baseEvents = activeSampleEvents;
        const maxSeq = baseEvents.reduce((m, e) => Math.max(m, e.seq || 0), 0);
        const nextEvents: TreeEvent[] = [
          ...baseEvents,
          { seq: maxSeq + 1, kind: 'answered', node: nodeId, detail: answer },
        ];
        const nextNodes = baseTree.nodes.map((n) =>
          n.id === nodeId && n.status === 'needs_you'
            ? {
                ...n,
                status: 'done',
                result: n.result
                  ? `${n.result}\n\nAnswer: ${answer}`
                  : `Answer: ${answer}`,
              }
            : n
        );
        const stillNeedsYou = nextNodes.some((n) => n.status === 'needs_you');
        const nextTree: TreeData = {
          ...baseTree,
          status: stillNeedsYou ? 'needs_you' : 'running',
          nodes: nextNodes,
          updated: Math.floor(Date.now() / 1000),
        };
        setSampleOverride({ tree: nextTree, events: nextEvents });
        return { ok: true };
      }

      if (selectedRun.kind !== 'tree' || !selectedRun.treeId) {
        return { ok: false, error: 'This run is not waiting for an answer.' };
      }

      try {
        const resp = await fetch(`/api/rat-core/trees/${selectedRun.treeId}/answer`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nodeId, answer }),
        });
        const body = await readJsonBody<{
          ok?: boolean;
          tree?: TreeData;
          events?: TreeEvent[];
          error?: string;
        }>(resp);
        if (!resp.ok || !body?.ok) {
          return {
            ok: false,
            error: body?.error || `Could not send answer (HTTP ${resp.status}).`,
          };
        }
        if (body.tree) setLoadedTree(body.tree);
        if (Array.isArray(body.events)) setLoadedEvents(body.events);
        void fetchTreeList();
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not reach server.',
        };
      }
    },
    [activeSampleEvents, activeSampleTree, fetchTreeList, selectedRun]
  );

  const selectedTree = useMemo(() => {
    if (!selectedRun) return null;
    if (selectedRun.kind === 'sample' && selectedRun.treeId) {
      if (sampleOverride) return sampleOverride.tree;
      return findSampleGraph(selectedRun.treeId)?.tree ?? sampleRecord.tree;
    }
    if (selectedRun.kind === 'tree') {
      return loadedTree;
    }
    return null;
  }, [loadedTree, sampleOverride, sampleRecord.tree, selectedRun]);

  const selectedEvents = useMemo(() => {
    if (!selectedRun) return [];
    if (selectedRun.kind === 'sample' && selectedRun.treeId) {
      if (sampleOverride) return sampleOverride.events;
      return findSampleGraph(selectedRun.treeId)?.events ?? sampleRecord.events;
    }
    if (selectedRun.kind === 'tree') {
      return loadedEvents;
    }
    return [];
  }, [loadedEvents, sampleOverride, sampleRecord.events, selectedRun]);

  return {
    runs,
    selectedRunId,
    selectRun,
    selectedRun,
    selectedTree,
    selectedEvents,
    loadingTree,
    authRequired,
    coreOffline,
    coreErrorDetail,
    showSample,
    openSample,
    closeSample,
    answerNeedsYou,
    refreshTrees: () => void fetchTreeList(),
  };
}
