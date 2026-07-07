import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchPrepaidQuota,
  normalizeRatCoreEvolve,
  normalizeRatCoreHistory,
  normalizeRatCoreRunResponse,
  normalizeRatCoreStatus,
  normalizeRatCoreVitals,
  updatePrepaidQuota,
  type AgentSubView,
  type PrepaidQuotaSnapshot,
  type RatCoreEvolveReport,
  type RatCoreHandoffResponse,
  type RatCoreHistoryResponse,
  type RatCoreLaneSelection,
  type RatCoreProposalResponse,
  type RatCoreRunResponse,
  type RatCoreStatus,
  type RatCoreVitals,
  type RawLogPreview,
} from '../engine/ratCoreBridge';
import { buildActiveCoreTask, type ActiveCoreTask } from '../engine/raceProgress';

export interface UseRatCoreReturn {
  pinnedLane: RatCoreLaneSelection;
  setPinnedLane: (lane: RatCoreLaneSelection) => void;
  activeSubView: AgentSubView;
  setActiveSubView: (view: AgentSubView) => void;

  status: RatCoreStatus | null;
  vitals: RatCoreVitals | null;
  prepaidQuota: PrepaidQuotaSnapshot | null;
  history: RatCoreHistoryResponse | null;
  evolve: RatCoreEvolveReport | null;

  loadingStatus: boolean;
  loadingQuota: boolean;
  quotaError: string | null;
  loadingHistory: boolean;
  loadingEvolve: boolean;
  runningTask: boolean;
  activeTask: ActiveCoreTask | null;
  runningHandoff: boolean;
  draftingProposal: boolean;

  lastRun: RatCoreRunResponse | null;
  lastHandoff: RatCoreHandoffResponse | null;
  lastProposal: RatCoreProposalResponse | null;

  selectedRawTaskId: string | null;
  rawPreview: RawLogPreview | null;
  loadingRaw: boolean;

  refreshStatusAndVitals: () => Promise<void>;
  refreshPrepaidQuota: () => Promise<void>;
  mutatePrepaidQuota: (payload: {
    balanceTokens?: number;
    topUpTokens?: number;
    resetUsage?: boolean;
  }) => Promise<void>;
  refreshHistory: () => Promise<void>;
  refreshEvolve: () => Promise<void>;
  inspectRawLog: (taskId: string) => Promise<void>;
  clearRawLog: () => void;
  runCoreTask: (opts: {
    prompt: string;
    agent?: RatCoreLaneSelection;
    raceAgents?: string[];
  }) => Promise<RatCoreRunResponse>;
  runHandoff: () => Promise<RatCoreHandoffResponse>;
  draftEvolveProposal: () => Promise<RatCoreProposalResponse>;
}

export function useRatCore(active: boolean): UseRatCoreReturn {
  const [pinnedLane, setPinnedLane] = useState<RatCoreLaneSelection>('auto');
  const [activeSubView, setActiveSubView] = useState<AgentSubView>('run');

  const [status, setStatus] = useState<RatCoreStatus | null>(null);
  const [vitals, setVitals] = useState<RatCoreVitals | null>(null);
  const [prepaidQuota, setPrepaidQuota] = useState<PrepaidQuotaSnapshot | null>(null);
  const [history, setHistory] = useState<RatCoreHistoryResponse | null>(null);
  const [evolve, setEvolve] = useState<RatCoreEvolveReport | null>(null);

  const [loadingStatus, setLoadingStatus] = useState(false);
  const [loadingQuota, setLoadingQuota] = useState(false);
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [loadingEvolve, setLoadingEvolve] = useState(false);
  const [runningTask, setRunningTask] = useState(false);
  const [activeTask, setActiveTask] = useState<ActiveCoreTask | null>(null);
  const [runningHandoff, setRunningHandoff] = useState(false);
  const [draftingProposal, setDraftingProposal] = useState(false);

  const [lastRun, setLastRun] = useState<RatCoreRunResponse | null>(null);
  const [lastHandoff, setLastHandoff] = useState<RatCoreHandoffResponse | null>(null);
  const [lastProposal, setLastProposal] = useState<RatCoreProposalResponse | null>(null);

  const [selectedRawTaskId, setSelectedRawTaskId] = useState<string | null>(null);
  const [rawPreview, setRawPreview] = useState<RawLogPreview | null>(null);
  const [loadingRaw, setLoadingRaw] = useState(false);

  const hasLoadedInitialRef = useRef(false);
  const phaseTimersRef = useRef<number[]>([]);

  const refreshPrepaidQuota = useCallback(async () => {
    setLoadingQuota(true);
    try {
      const snap = await fetchPrepaidQuota();
      if (snap) {
        setPrepaidQuota(snap);
        setQuotaError(null);
      } else {
        setQuotaError('quota offline');
      }
    } finally {
      setLoadingQuota(false);
    }
  }, []);

  const mutatePrepaidQuota = useCallback(
    async (payload: { balanceTokens?: number; topUpTokens?: number; resetUsage?: boolean }) => {
      setLoadingQuota(true);
      try {
        const snap = await updatePrepaidQuota(payload);
        if (snap) {
          setPrepaidQuota(snap);
          setQuotaError(null);
        }
      } finally {
        setLoadingQuota(false);
      }
    },
    []
  );

  const refreshStatusAndVitals = useCallback(async () => {
    setLoadingStatus(true);
    setLoadingQuota(true);
    try {
      const [statusRes, vitalsRes, quotaSnap] = await Promise.all([
        fetch('/api/rat-core/status').then((r) => r.json()).catch(() => null),
        fetch('/api/rat-core/vitals').then((r) => r.json()).catch(() => null),
        fetchPrepaidQuota(),
      ]);
      setStatus(normalizeRatCoreStatus(statusRes));
      setVitals(normalizeRatCoreVitals(vitalsRes));
      if (quotaSnap) {
        setPrepaidQuota(quotaSnap);
        setQuotaError(null);
      } else {
        setQuotaError('quota offline');
      }
    } finally {
      setLoadingStatus(false);
      setLoadingQuota(false);
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const data = await fetch('/api/rat-core/history?limit=30')
        .then((r) => r.json())
        .catch(() => null);
      setHistory(normalizeRatCoreHistory(data));
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const refreshEvolve = useCallback(async () => {
    setLoadingEvolve(true);
    try {
      const data = await fetch('/api/rat-core/evolve')
        .then((r) => r.json())
        .catch(() => null);
      setEvolve(normalizeRatCoreEvolve(data));
    } finally {
      setLoadingEvolve(false);
    }
  }, []);

  const inspectRawLog = useCallback(async (taskId: string) => {
    if (selectedRawTaskId === taskId && rawPreview?.ok) {
      setSelectedRawTaskId(null);
      setRawPreview(null);
      return;
    }
    setSelectedRawTaskId(taskId);
    setLoadingRaw(true);
    setRawPreview(null);
    try {
      const resp = await fetch(`/api/rat-core/raw?taskId=${encodeURIComponent(taskId)}`);
      const data = (await resp.json()) as RawLogPreview;
      setRawPreview(data);
    } catch (err) {
      setRawPreview({
        ok: false,
        error: err instanceof Error ? err.message : 'Không đọc được raw log.',
      });
    } finally {
      setLoadingRaw(false);
    }
  }, [rawPreview?.ok, selectedRawTaskId]);

  const clearRawLog = useCallback(() => {
    setSelectedRawTaskId(null);
    setRawPreview(null);
  }, []);

  const clearPhaseTimers = useCallback(() => {
    for (const timerId of phaseTimersRef.current) {
      window.clearTimeout(timerId);
    }
    phaseTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      clearPhaseTimers();
    };
  }, [clearPhaseTimers]);

  const runCoreTask = useCallback(
    async (opts: {
      prompt: string;
      agent?: RatCoreLaneSelection;
      raceAgents?: string[];
    }): Promise<RatCoreRunResponse> => {
      clearPhaseTimers();
      setRunningTask(true);
      setActiveTask(buildActiveCoreTask(opts));

      // Advance phase indicators honestly while the real /api/rat-core/run request is in flight
      const toRunning = window.setTimeout(() => {
        setActiveTask((prev) => (prev ? { ...prev, phase: 'running' } : null));
      }, 450);
      const toVerifying = window.setTimeout(() => {
        setActiveTask((prev) => (prev ? { ...prev, phase: 'verifying' } : null));
      }, 1500);
      phaseTimersRef.current = [toRunning, toVerifying];

      try {
        const resp = await fetch('/api/rat-core/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: opts.prompt,
            agent: opts.agent && opts.agent !== 'auto' ? opts.agent : undefined,
            raceAgents: opts.raceAgents,
          }),
        });
        const raw = await resp.json();
        const normalized = normalizeRatCoreRunResponse(raw);
        setLastRun(normalized);
        if (normalized.ok) {
          void refreshHistory();
          void refreshStatusAndVitals();
        }
        return normalized;
      } catch (err) {
        const failed: RatCoreRunResponse = {
          ok: false,
          available: false,
          mode: 'unavailable',
          reason: err instanceof Error ? err.message : 'Could not connect to rat_core.',
        };
        setLastRun(failed);
        return failed;
      } finally {
        clearPhaseTimers();
        setActiveTask(null);
        setRunningTask(false);
      }
    },
    [clearPhaseTimers, refreshHistory, refreshStatusAndVitals]
  );

  const runHandoff = useCallback(async (): Promise<RatCoreHandoffResponse> => {
    setRunningHandoff(true);
    try {
      const resp = await fetch('/api/rat-core/handoff', { method: 'POST' });
      const data = (await resp.json()) as RatCoreHandoffResponse;
      setLastHandoff(data);
      void refreshStatusAndVitals();
      return data;
    } catch (err) {
      const failed: RatCoreHandoffResponse = {
        ok: false,
        available: false,
        summary: '',
        tokens_before: 0,
        tokens_after: 0,
        used_ollama: false,
        reason: err instanceof Error ? err.message : 'Không thực hiện được handoff.',
      };
      setLastHandoff(failed);
      return failed;
    } finally {
      setRunningHandoff(false);
    }
  }, [refreshStatusAndVitals]);

  const draftEvolveProposal = useCallback(async (): Promise<RatCoreProposalResponse> => {
    setDraftingProposal(true);
    try {
      const resp = await fetch('/api/rat-core/evolve/propose', { method: 'POST' });
      const data = (await resp.json()) as RatCoreProposalResponse;
      setLastProposal(data);
      return data;
    } catch (err) {
      const failed: RatCoreProposalResponse = {
        ok: false,
        available: false,
        reason: err instanceof Error ? err.message : 'Không gọi được Ollama.',
      };
      setLastProposal(failed);
      return failed;
    } finally {
      setDraftingProposal(false);
    }
  }, []);

  // Load status & vitals once when the sheet first unfolds
  useEffect(() => {
    if (active && !hasLoadedInitialRef.current) {
      hasLoadedInitialRef.current = true;
      void refreshStatusAndVitals();
    }
  }, [active, refreshStatusAndVitals]);

  // Lazy-load history / evolve when their sub-views become active
  useEffect(() => {
    if (!active) return;
    if (activeSubView === 'history' && history === null) {
      void refreshHistory();
    } else if (activeSubView === 'evolve' && evolve === null) {
      void refreshEvolve();
    }
  }, [active, activeSubView, evolve, history, refreshEvolve, refreshHistory]);

  return {
    pinnedLane,
    setPinnedLane,
    activeSubView,
    setActiveSubView,
    status,
    vitals,
    prepaidQuota,
    history,
    evolve,
    loadingStatus,
    loadingQuota,
    quotaError,
    loadingHistory,
    loadingEvolve,
    runningTask,
    activeTask,
    runningHandoff,
    draftingProposal,
    lastRun,
    lastHandoff,
    lastProposal,
    selectedRawTaskId,
    rawPreview,
    loadingRaw,
    refreshStatusAndVitals,
    refreshPrepaidQuota,
    mutatePrepaidQuota,
    refreshHistory,
    refreshEvolve,
    inspectRawLog,
    clearRawLog,
    runCoreTask,
    runHandoff,
    draftEvolveProposal,
  };
}
