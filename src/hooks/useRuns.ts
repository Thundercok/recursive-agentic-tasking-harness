import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { readJsonBody } from '../engine/httpJson';
import { buildUnifiedRuns, type UnifiedRunItem } from '../engine/runsModel';
import { findSampleGraph, SAMPLE_GRAPHS } from '../engine/sampleGraphs';
import {
  LIVE,
  mergeEvents,
  type TreeData,
  type TreeEvent,
  type TreeSummary,
} from '../engine/treeView';
import type { WorkspaceConversation } from '../engine/workspaceStore';

export interface TreeActionResult {
  ok: boolean;
  error?: string;
}

export type AnswerNeedsYouResult = TreeActionResult;

export type NeedsYouGateKind = 'budget' | 'quota' | 'question';

export interface DecideNeedsYouParams {
  decision: 'approve' | 'decline';
  kind?: NeedsYouGateKind;
  nodeId?: string;
  note?: string;
  resume?: boolean;
}

export interface UpdateNodeParams {
  nodeId: string;
  goal?: string;
  check?: string;
  lane?: string;
  status?: 'waiting' | 'skipped';
  retry?: boolean;
  resume?: boolean;
}

export interface UseRunsResult {
  runs: UnifiedRunItem[];
  selectedRunId: string | null;
  selectRun: (id: string | null) => void;
  selectedRun: UnifiedRunItem | null;
  selectedTree: TreeData | null;
  selectedEvents: TreeEvent[];
  loadingTree: boolean;
  webManagedRunning: boolean;
  authRequired: boolean;
  coreOffline: boolean;
  coreErrorDetail: string;
  showSample: boolean;
  openSample: () => void;
  closeSample: () => void;
  answerNeedsYou: (nodeId: string, answer: string) => Promise<TreeActionResult>;
  decideNeedsYou: (params: DecideNeedsYouParams) => Promise<TreeActionResult>;
  resumeTree: (builder?: string) => Promise<TreeActionResult>;
  cancelTree: (mode?: 'pause' | 'cancel') => Promise<TreeActionResult>;
  updateNode: (params: UpdateNodeParams) => Promise<TreeActionResult>;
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
  const [webManagedRunning, setWebManagedRunning] = useState(false);
  const userChoseRunRef = useRef(false);
  const lastSeqRef = useRef(0);

  const sampleRecord = SAMPLE_GRAPHS[0];
  const activeSampleTree = sampleOverride?.tree ?? sampleRecord.tree;
  const activeSampleEvents = sampleOverride?.events ?? sampleRecord.events;

  const fetchTreeList = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/rat-core/trees');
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

  // Poll tree list gently every 60s, pausing when tab is hidden and refreshing immediately on return
  useEffect(() => {
    void fetchTreeList();
    const timer = window.setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void fetchTreeList();
      }
    }, 60000);
    const onVisibility = () => {
      if (!document.hidden) void fetchTreeList();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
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

  // Incremental event polling (?after=<lastSeq>) + visibility-aware pause for selected real trees
  const selectedTreeId = selectedRun?.kind === 'tree' ? selectedRun.treeId ?? null : null;

  useEffect(() => {
    if (!selectedTreeId) {
      setLoadedTree(null);
      setLoadedEvents([]);
      setLoadingTree(false);
      setWebManagedRunning(false);
      lastSeqRef.current = 0;
      return;
    }

    let cancelled = false;
    let timer = 0;
    lastSeqRef.current = 0;
    setLoadedEvents([]);
    setLoadingTree(true);

    const scheduleNext = (delayMs: number) => {
      window.clearTimeout(timer);
      if (cancelled) return;
      timer = window.setTimeout(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        void poll();
      }, delayMs);
    };

    const poll = async () => {
      try {
        const after = lastSeqRef.current;
        const url =
          after > 0
            ? `/api/rat-core/trees/${selectedTreeId}?after=${after}`
            : `/api/rat-core/trees/${selectedTreeId}`;
        const resp = await apiFetch(url);
        if (resp.status === 401) {
          if (!cancelled) {
            setAuthRequired(true);
            setLoadingTree(false);
          }
          return;
        }
        const body = await readJsonBody<{
          ok: boolean;
          tree?: TreeData;
          events?: TreeEvent[];
          webManagedRunning?: boolean;
        }>(resp);
        if (cancelled) return;
        setLoadingTree(false);
        if (body?.ok && body.tree) {
          setLoadedTree(body.tree);
          setWebManagedRunning(Boolean(body.webManagedRunning));
          const fresh = Array.isArray(body.events) ? body.events : [];
          if (after === 0) {
            setLoadedEvents(fresh);
            lastSeqRef.current = fresh.reduce((m, e) => Math.max(m, e.seq || 0), 0);
          } else if (fresh.length > 0) {
            setLoadedEvents((prev) => {
              const merged = mergeEvents(prev, fresh);
              lastSeqRef.current = merged.reduce((m, e) => Math.max(m, e.seq || 0), after);
              return merged;
            });
          }
          if (LIVE.has(body.tree.status) || body.webManagedRunning) {
            scheduleNext(1500);
          }
        }
      } catch {
        if (!cancelled) {
          setLoadingTree(false);
          scheduleNext(3500);
        }
      }
    };

    const onVisibility = () => {
      if (!document.hidden && !cancelled) {
        void poll();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [selectedTreeId]);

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

  const applyServerTreeResponse = useCallback(
    (body: { tree?: TreeData; events?: TreeEvent[]; webManagedRunning?: boolean }) => {
      if (body.tree) setLoadedTree(body.tree);
      if (Array.isArray(body.events)) {
        setLoadedEvents(body.events);
        lastSeqRef.current = body.events.reduce((m, e) => Math.max(m, e.seq || 0), 0);
      }
      if (typeof body.webManagedRunning === 'boolean') {
        setWebManagedRunning(body.webManagedRunning);
      }
      void fetchTreeList();
    },
    [fetchTreeList]
  );

  const answerNeedsYou = useCallback(
    async (nodeId: string, rawAnswer: string): Promise<TreeActionResult> => {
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
        const resp = await apiFetch(`/api/rat-core/trees/${selectedRun.treeId}/answer`, {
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
        applyServerTreeResponse(body);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not reach server.',
        };
      }
    },
    [activeSampleEvents, activeSampleTree, applyServerTreeResponse, selectedRun]
  );

  const decideNeedsYou = useCallback(
    async (params: DecideNeedsYouParams): Promise<TreeActionResult> => {
      if (!selectedRun) return { ok: false, error: 'No run selected.' };
      const kind = params.kind ?? 'question';
      const shouldResume = params.decision === 'approve' && params.resume !== false;

      if (selectedRun.kind === 'sample') {
        const baseTree = activeSampleTree;
        const baseEvents = activeSampleEvents;
        const maxSeq = baseEvents.reduce((m, e) => Math.max(m, e.seq || 0), 0);
        const targetNode =
          params.nodeId ||
          baseTree.nodes.find((n) => n.status === 'needs_you')?.id ||
          'root';
        const detail =
          params.note?.trim() ||
          (params.decision === 'approve'
            ? kind === 'budget'
              ? 'Approved budget increase'
              : kind === 'quota'
                ? 'Approved quota override'
                : 'Approved'
            : 'Declined and paused');

        const nextEvents: TreeEvent[] = [
          ...baseEvents,
          { seq: maxSeq + 1, kind: 'answered', node: targetNode, detail },
        ];
        const nextNodes = baseTree.nodes.map((n) => {
          if (n.id !== targetNode || n.status !== 'needs_you') return n;
          if (params.decision === 'approve') {
            return {
              ...n,
              status: 'running',
              result: n.result ? `${n.result}\n\nDecision: ${detail}` : `Decision: ${detail}`,
            };
          }
          return n;
        });
        const stillNeedsYou = nextNodes.some((n) => n.status === 'needs_you');
        const nextBudget =
          params.decision === 'approve' && kind === 'budget'
            ? {
                ...baseTree.budget,
                max_usd: Number((Math.max(1, baseTree.budget.max_usd || 1) * 2).toFixed(2)),
                max_tokens: Math.max(10000, baseTree.budget.max_tokens || 10000) * 2,
              }
            : baseTree.budget;
        const nextStatus =
          params.decision === 'decline'
            ? 'paused'
            : stillNeedsYou
              ? 'needs_you'
              : shouldResume
                ? 'running'
                : 'paused';

        setSampleOverride({
          tree: {
            ...baseTree,
            status: nextStatus,
            budget: nextBudget,
            nodes: nextNodes,
            updated: Math.floor(Date.now() / 1000),
          },
          events: nextEvents,
        });
        return { ok: true };
      }

      if (selectedRun.kind !== 'tree' || !selectedRun.treeId) {
        return { ok: false, error: 'This run does not support structured decisions.' };
      }

      try {
        const resp = await apiFetch(`/api/rat-core/trees/${selectedRun.treeId}/decide`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            decision: params.decision,
            kind,
            nodeId: params.nodeId,
            note: params.note,
            resume: shouldResume,
          }),
        });
        const body = await readJsonBody<{
          ok?: boolean;
          tree?: TreeData;
          events?: TreeEvent[];
          webManagedRunning?: boolean;
          error?: string;
        }>(resp);
        if (!resp.ok || !body?.ok) {
          return {
            ok: false,
            error: body?.error || `Could not submit decision (HTTP ${resp.status}).`,
          };
        }
        applyServerTreeResponse(body);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not reach server.',
        };
      }
    },
    [activeSampleEvents, activeSampleTree, applyServerTreeResponse, selectedRun]
  );

  const resumeTree = useCallback(
    async (builder?: string): Promise<TreeActionResult> => {
      if (!selectedRun) return { ok: false, error: 'No run selected.' };

      if (selectedRun.kind === 'sample') {
        const baseTree = activeSampleTree;
        const baseEvents = activeSampleEvents;
        const maxSeq = baseEvents.reduce((m, e) => Math.max(m, e.seq || 0), 0);
        setSampleOverride({
          tree: {
            ...baseTree,
            status: 'running',
            updated: Math.floor(Date.now() / 1000),
          },
          events: [
            ...baseEvents,
            { seq: maxSeq + 1, kind: 'tree_resume', detail: builder || '' },
          ],
        });
        return { ok: true };
      }

      if (selectedRun.kind !== 'tree' || !selectedRun.treeId) {
        return { ok: false, error: 'Only task tree runs can be resumed.' };
      }

      try {
        const resp = await apiFetch(`/api/rat-core/trees/${selectedRun.treeId}/resume`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(builder ? { builder } : {}),
        });
        const body = await readJsonBody<{
          ok?: boolean;
          tree?: TreeData;
          events?: TreeEvent[];
          webManagedRunning?: boolean;
          error?: string;
        }>(resp);
        if (!resp.ok || !body?.ok) {
          return {
            ok: false,
            error: body?.error || `Could not resume run (HTTP ${resp.status}).`,
          };
        }
        applyServerTreeResponse(body);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not reach server.',
        };
      }
    },
    [activeSampleEvents, activeSampleTree, applyServerTreeResponse, selectedRun]
  );

  const cancelTree = useCallback(
    async (mode: 'pause' | 'cancel' = 'pause'): Promise<TreeActionResult> => {
      if (!selectedRun) return { ok: false, error: 'No run selected.' };
      const targetStatus = mode === 'cancel' ? 'cancelled' : 'paused';

      if (selectedRun.kind === 'sample') {
        const baseTree = activeSampleTree;
        const baseEvents = activeSampleEvents;
        const maxSeq = baseEvents.reduce((m, e) => Math.max(m, e.seq || 0), 0);
        const nextNodes = baseTree.nodes.map((n) =>
          n.status === 'running' ? { ...n, status: 'waiting' } : n
        );
        setSampleOverride({
          tree: {
            ...baseTree,
            status: targetStatus,
            nodes: nextNodes,
            updated: Math.floor(Date.now() / 1000),
          },
          events: [
            ...baseEvents,
            {
              seq: maxSeq + 1,
              kind: 'tree_end',
              tree_status: targetStatus,
              detail: mode === 'cancel' ? 'Cancelled from RAT Desk' : 'Paused from RAT Desk',
            },
          ],
        });
        return { ok: true };
      }

      if (selectedRun.kind !== 'tree' || !selectedRun.treeId) {
        return { ok: false, error: 'Only task tree runs can be paused.' };
      }

      try {
        const resp = await apiFetch(`/api/rat-core/trees/${selectedRun.treeId}/cancel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode }),
        });
        const body = await readJsonBody<{
          ok?: boolean;
          tree?: TreeData;
          events?: TreeEvent[];
          webManagedRunning?: boolean;
          error?: string;
        }>(resp);
        if (!resp.ok || !body?.ok) {
          return {
            ok: false,
            error: body?.error || `Could not pause run (HTTP ${resp.status}).`,
          };
        }
        applyServerTreeResponse(body);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not reach server.',
        };
      }
    },
    [activeSampleEvents, activeSampleTree, applyServerTreeResponse, selectedRun]
  );

  const updateNode = useCallback(
    async (params: UpdateNodeParams): Promise<TreeActionResult> => {
      if (!selectedRun) return { ok: false, error: 'No run selected.' };

      if (selectedRun.kind === 'sample') {
        const baseTree = activeSampleTree;
        const baseEvents = activeSampleEvents;
        const maxSeq = baseEvents.reduce((m, e) => Math.max(m, e.seq || 0), 0);

        const patchNode = (n: TreeData['root']) => {
          if (n.id !== params.nodeId) return n;
          return {
            ...n,
            ...(params.goal !== undefined ? { goal: params.goal } : {}),
            ...(params.check !== undefined ? { check: params.check } : {}),
            ...(params.lane !== undefined ? { lane: params.lane === 'auto' ? '' : params.lane } : {}),
            ...(params.retry
              ? { status: 'waiting', error_lines: [], result: '' }
              : params.status
                ? { status: params.status }
                : {}),
          };
        };

        const nextRoot = patchNode(baseTree.root);
        const nextNodes = baseTree.nodes.map(patchNode);
        const nextTreeStatus = params.resume
          ? 'running'
          : params.retry && (baseTree.status === 'failed' || baseTree.status === 'cancelled')
            ? 'paused'
            : baseTree.status;

        setSampleOverride({
          tree: {
            ...baseTree,
            status: nextTreeStatus,
            root: nextRoot,
            nodes: nextNodes,
            updated: Math.floor(Date.now() / 1000),
          },
          events: [
            ...baseEvents,
            {
              seq: maxSeq + 1,
              kind: 'node_updated',
              node: params.nodeId,
              detail: params.retry
                ? params.lane
                  ? `Queued retry on ${params.lane}`
                  : 'Queued retry'
                : params.status
                  ? `Marked ${params.status}`
                  : 'Updated step instructions',
            },
          ],
        });
        return { ok: true };
      }

      if (selectedRun.kind !== 'tree' || !selectedRun.treeId) {
        return { ok: false, error: 'This run does not support step steering.' };
      }

      try {
        const resp = await apiFetch(
          `/api/rat-core/trees/${selectedRun.treeId}/nodes/${encodeURIComponent(params.nodeId)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              goal: params.goal,
              check: params.check,
              lane: params.lane,
              status: params.status,
              retry: params.retry,
              resume: params.resume,
            }),
          }
        );
        const body = await readJsonBody<{
          ok?: boolean;
          tree?: TreeData;
          events?: TreeEvent[];
          webManagedRunning?: boolean;
          error?: string;
        }>(resp);
        if (!resp.ok || !body?.ok) {
          return {
            ok: false,
            error: body?.error || `Could not update step (HTTP ${resp.status}).`,
          };
        }
        applyServerTreeResponse(body);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Could not reach server.',
        };
      }
    },
    [activeSampleEvents, activeSampleTree, applyServerTreeResponse, selectedRun]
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
    webManagedRunning,
    authRequired,
    coreOffline,
    coreErrorDetail,
    showSample,
    openSample,
    closeSample,
    answerNeedsYou,
    decideNeedsYou,
    resumeTree,
    cancelTree,
    updateNode,
    refreshTrees: () => void fetchTreeList(),
  };
}
