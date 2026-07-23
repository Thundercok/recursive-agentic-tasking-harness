import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readJsonBody } from '../engine/httpJson';
import { buildUnifiedRuns, type UnifiedRunItem } from '../engine/runsModel';
import { findSampleGraph, SAMPLE_GRAPHS } from '../engine/sampleGraphs';
import {
  LIVE,
  type TreeData,
  type TreeSummary,
} from '../engine/treeView';
import type { WorkspaceConversation } from '../engine/workspaceStore';

export interface UseRunsResult {
  runs: UnifiedRunItem[];
  selectedRunId: string | null;
  selectRun: (id: string | null) => void;
  selectedRun: UnifiedRunItem | null;
  selectedTree: TreeData | null;
  loadingTree: boolean;
  coreOffline: boolean;
  coreErrorDetail: string;
  showSample: boolean;
  openSample: () => void;
  closeSample: () => void;
  refreshTrees: () => void;
}

export function useRuns({
  conversations,
  activeProjectId,
  activeConversationId,
  hasActiveTask,
}: {
  conversations: WorkspaceConversation[];
  activeProjectId: string;
  activeConversationId: string;
  hasActiveTask: boolean;
}): UseRunsResult {
  const [realSummaries, setRealSummaries] = useState<TreeSummary[]>([]);
  const [coreOffline, setCoreOffline] = useState(false);
  const [coreErrorDetail, setCoreErrorDetail] = useState('');
  const [showSample, setShowSample] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [loadedTree, setLoadedTree] = useState<TreeData | null>(null);
  const [loadingTree, setLoadingTree] = useState(false);
  const userChoseRunRef = useRef(false);

  const sampleRecord = SAMPLE_GRAPHS[0];

  const fetchTreeList = useCallback(async () => {
    try {
      const resp = await fetch('/api/rat-core/trees');
      const body = await readJsonBody<{
        available?: boolean;
        reason?: string;
        trees?: TreeSummary[];
      }>(resp);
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
        activeConversationId,
        hasActiveTask,
        sampleTree: showSample ? sampleRecord.tree : null,
      }),
    [
      activeConversationId,
      activeProjectId,
      conversations,
      hasActiveTask,
      realSummaries,
      sampleRecord.tree,
      showSample,
    ]
  );

  // Auto-select the top run if runs exist and user hasn't explicitly chosen "New run"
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

  // Poll full tree data when a real saved tree run is selected
  useEffect(() => {
    if (!selectedRun || selectedRun.kind !== 'tree' || !selectedRun.treeId) {
      setLoadedTree(null);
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
        const body = await readJsonBody<{ ok: boolean; tree?: TreeData }>(resp);
        if (cancelled) return;
        setLoadingTree(false);
        if (body?.ok && body.tree) {
          setLoadedTree(body.tree);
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
    setSelectedRunId((prev) => (prev?.startsWith('sample:') ? null : prev));
  }, []);

  const selectedTree = useMemo(() => {
    if (!selectedRun) return null;
    if (selectedRun.kind === 'sample' && selectedRun.treeId) {
      return findSampleGraph(selectedRun.treeId)?.tree ?? sampleRecord.tree;
    }
    if (selectedRun.kind === 'tree') {
      return loadedTree;
    }
    return null;
  }, [loadedTree, sampleRecord.tree, selectedRun]);

  return {
    runs,
    selectedRunId,
    selectRun,
    selectedRun,
    selectedTree,
    loadingTree,
    coreOffline,
    coreErrorDetail,
    showSample,
    openSample,
    closeSample,
    refreshTrees: () => void fetchTreeList(),
  };
}
