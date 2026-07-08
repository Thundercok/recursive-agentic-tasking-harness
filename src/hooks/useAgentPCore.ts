import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchDietStatus,
  fetchPrepaidQuota,
  fetchAgentPCoreModels,
  normalizeAgentPCoreDietSavings,
  normalizeAgentPCoreEvolve,
  normalizeAgentPCoreHistory,
  normalizeAgentPCoreRunResponse,
  normalizeAgentPCoreStatus,
  normalizeAgentPCoreVitals,
  requestAgentPCoreTrim,
  updateDietSettings,
  updatePrepaidQuota,
  type AgentSubView,
  type PrepaidQuotaSnapshot,
  type AgentPCoreDietSavings,
  type AgentPCoreEvolveReport,
  type AgentPCoreHandoffResponse,
  type AgentPCoreHistoryResponse,
  type AgentPCoreLaneSelection,
  type AgentPCoreModelOption,
  type AgentPCoreProposalResponse,
  type AgentPCoreRunResponse,
  type AgentPCoreStatus,
  type AgentPCoreTrimResponse,
  type AgentPCoreVitals,
  type RawLogPreview,
} from '../engine/agentPCoreBridge';
import {
  applyRaceProgressEvent,
  buildActiveCoreTask,
  computeRaceProgressRatio,
  type ActiveCoreTask,
  type AgentPCoreProgressEvent,
} from '../engine/raceProgress';

export type AgentPCoreSessionMode = 'build' | 'plan' | 'architect' | 'ask';
export type AgentPCoreEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const AGENT_P_CORE_MODES: readonly AgentPCoreSessionMode[] = ['build', 'plan', 'architect', 'ask'];
export const AGENT_P_CORE_EFFORTS: readonly AgentPCoreEffortLevel[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

export interface UseAgentPCoreReturn {
  pinnedLane: AgentPCoreLaneSelection;
  setPinnedLane: (lane: AgentPCoreLaneSelection) => void;
  sessionMode: AgentPCoreSessionMode;
  setSessionMode: (mode: AgentPCoreSessionMode) => void;
  cycleSessionMode: () => AgentPCoreSessionMode;
  effort: AgentPCoreEffortLevel;
  setEffort: (effort: AgentPCoreEffortLevel) => void;
  selectedModel: string;
  setSelectedModel: (model: string) => void;
  availableModels: AgentPCoreModelOption[];
  loadingModels: boolean;

  activeSubView: AgentSubView;
  setActiveSubView: (view: AgentSubView) => void;

  status: AgentPCoreStatus | null;
  vitals: AgentPCoreVitals | null;
  prepaidQuota: PrepaidQuotaSnapshot | null;
  dietLedger: AgentPCoreDietSavings | null;
  history: AgentPCoreHistoryResponse | null;
  evolve: AgentPCoreEvolveReport | null;

  loadingStatus: boolean;
  loadingQuota: boolean;
  loadingDiet: boolean;
  quotaError: string | null;
  loadingHistory: boolean;
  loadingEvolve: boolean;
  runningTask: boolean;
  activeTask: ActiveCoreTask | null;
  runningHandoff: boolean;
  runningTrim: boolean;
  draftingProposal: boolean;

  lastRun: AgentPCoreRunResponse | null;
  lastHandoff: AgentPCoreHandoffResponse | null;
  lastTrim: AgentPCoreTrimResponse | null;
  lastProposal: AgentPCoreProposalResponse | null;

  selectedRawTaskId: string | null;
  rawPreview: RawLogPreview | null;
  loadingRaw: boolean;

  refreshStatusAndVitals: () => Promise<void>;
  refreshPrepaidQuota: () => Promise<void>;
  refreshDietStatus: () => Promise<void>;
  mutateDietSettings: (payload: { dietPaused?: boolean; resetStats?: boolean }) => Promise<void>;
  ingestDietSnapshot: (raw: unknown) => void;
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
    agent?: AgentPCoreLaneSelection;
    raceAgents?: string[];
    model?: string;
    effort?: string;
    mode?: string;
    bypassDiet?: boolean;
    signal?: AbortSignal;
  }) => Promise<AgentPCoreRunResponse>;
  runHandoff: () => Promise<AgentPCoreHandoffResponse>;
  runTrim: () => Promise<AgentPCoreTrimResponse>;
  draftEvolveProposal: () => Promise<AgentPCoreProposalResponse>;
}

export function useAgentPCore(active: boolean): UseAgentPCoreReturn {
  const [pinnedLane, setPinnedLane] = useState<AgentPCoreLaneSelection>('auto');
  const [sessionMode, setSessionMode] = useState<AgentPCoreSessionMode>('build');
  const [effort, setEffort] = useState<AgentPCoreEffortLevel>('medium');
  const [selectedModel, setSelectedModel] = useState<string>('default');
  const [availableModels, setAvailableModels] = useState<AgentPCoreModelOption[]>([
    { slug: 'default', label: 'default' },
  ]);
  const [loadingModels, setLoadingModels] = useState(false);

  const [activeSubView, setActiveSubView] = useState<AgentSubView>('run');

  const [status, setStatus] = useState<AgentPCoreStatus | null>(null);
  const [vitals, setVitals] = useState<AgentPCoreVitals | null>(null);
  const [prepaidQuota, setPrepaidQuota] = useState<PrepaidQuotaSnapshot | null>(null);
  const [dietLedger, setDietLedger] = useState<AgentPCoreDietSavings | null>(null);
  const [history, setHistory] = useState<AgentPCoreHistoryResponse | null>(null);
  const [evolve, setEvolve] = useState<AgentPCoreEvolveReport | null>(null);

  const [loadingStatus, setLoadingStatus] = useState(false);
  const [loadingQuota, setLoadingQuota] = useState(false);
  const [loadingDiet, setLoadingDiet] = useState(false);
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [loadingEvolve, setLoadingEvolve] = useState(false);
  const [runningTask, setRunningTask] = useState(false);
  const [activeTask, setActiveTask] = useState<ActiveCoreTask | null>(null);
  const [runningHandoff, setRunningHandoff] = useState(false);
  const [runningTrim, setRunningTrim] = useState(false);
  const [draftingProposal, setDraftingProposal] = useState(false);

  const [lastRun, setLastRun] = useState<AgentPCoreRunResponse | null>(null);
  const [lastHandoff, setLastHandoff] = useState<AgentPCoreHandoffResponse | null>(null);
  const [lastTrim, setLastTrim] = useState<AgentPCoreTrimResponse | null>(null);
  const [lastProposal, setLastProposal] = useState<AgentPCoreProposalResponse | null>(null);

  const [selectedRawTaskId, setSelectedRawTaskId] = useState<string | null>(null);
  const [rawPreview, setRawPreview] = useState<RawLogPreview | null>(null);
  const [loadingRaw, setLoadingRaw] = useState(false);

  const hasLoadedInitialRef = useRef(false);
  const phaseTimersRef = useRef<number[]>([]);

  const cycleSessionMode = useCallback((): AgentPCoreSessionMode => {
    let next: AgentPCoreSessionMode = 'build';
    setSessionMode((prev) => {
      const idx = AGENT_P_CORE_MODES.indexOf(prev);
      next = AGENT_P_CORE_MODES[(idx + 1) % AGENT_P_CORE_MODES.length];
      return next;
    });
    return next;
  }, []);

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

  const refreshDietStatus = useCallback(async () => {
    setLoadingDiet(true);
    try {
      const snap = await fetchDietStatus();
      if (snap) {
        setDietLedger(snap);
      }
    } finally {
      setLoadingDiet(false);
    }
  }, []);

  const mutateDietSettings = useCallback(
    async (payload: { dietPaused?: boolean; resetStats?: boolean }) => {
      setLoadingDiet(true);
      try {
        const snap = await updateDietSettings(payload);
        if (snap) {
          setDietLedger(snap);
          setStatus((prev) => (prev ? { ...prev, diet_savings: snap } : prev));
        }
      } finally {
        setLoadingDiet(false);
      }
    },
    []
  );

  const ingestDietSnapshot = useCallback((raw: unknown) => {
    const normalized = normalizeAgentPCoreDietSavings(raw);
    if (normalized) {
      setDietLedger(normalized);
      setStatus((prev) => (prev ? { ...prev, diet_savings: normalized } : prev));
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
    setLoadingDiet(true);
    try {
      const [statusRes, vitalsRes, quotaSnap, dietSnap] = await Promise.all([
        fetch('/api/agent-p-core/status').then((r) => r.json()).catch(() => null),
        fetch('/api/agent-p-core/vitals').then((r) => r.json()).catch(() => null),
        fetchPrepaidQuota(),
        fetchDietStatus(),
      ]);
      const normStatus = normalizeAgentPCoreStatus(statusRes);
      setStatus(normStatus);
      setVitals(normalizeAgentPCoreVitals(vitalsRes));
      if (dietSnap) {
        setDietLedger(dietSnap);
      } else if (normStatus.diet_savings) {
        setDietLedger(normStatus.diet_savings);
      }
      if (quotaSnap) {
        setPrepaidQuota(quotaSnap);
        setQuotaError(null);
      } else {
        setQuotaError('quota offline');
      }
    } finally {
      setLoadingStatus(false);
      setLoadingQuota(false);
      setLoadingDiet(false);
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const data = await fetch('/api/agent-p-core/history?limit=30')
        .then((r) => r.json())
        .catch(() => null);
      setHistory(normalizeAgentPCoreHistory(data));
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const refreshEvolve = useCallback(async () => {
    setLoadingEvolve(true);
    try {
      const data = await fetch('/api/agent-p-core/evolve')
        .then((r) => r.json())
        .catch(() => null);
      setEvolve(normalizeAgentPCoreEvolve(data));
    } finally {
      setLoadingEvolve(false);
    }
  }, []);

  // Sync live model catalog from agent_p_core whenever active lane changes
  const effectiveModelAgent =
    pinnedLane !== 'auto'
      ? pinnedLane
      : status?.route?.agent || 'agy-claude';

  useEffect(() => {
    let cancelled = false;
    setLoadingModels(true);
    setSelectedModel('default');
    void fetchAgentPCoreModels(effectiveModelAgent)
      .then((models) => {
        if (cancelled) return;
        if (models.length > 0) {
          setAvailableModels(models);
        } else {
          setAvailableModels([{ slug: 'default', label: 'default' }]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingModels(false);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveModelAgent]);

  const inspectRawLog = useCallback(
    async (taskId: string) => {
      if (selectedRawTaskId === taskId && rawPreview?.ok) {
        setSelectedRawTaskId(null);
        setRawPreview(null);
        return;
      }
      setSelectedRawTaskId(taskId);
      setLoadingRaw(true);
      setRawPreview(null);
      try {
        const resp = await fetch(`/api/agent-p-core/raw?taskId=${encodeURIComponent(taskId)}`);
        const data = (await resp.json()) as RawLogPreview;
        setRawPreview(data);
      } catch (err) {
        setRawPreview({
          ok: false,
          error: err instanceof Error ? err.message : 'Could not read raw log.',
        });
      } finally {
        setLoadingRaw(false);
      }
    },
    [rawPreview?.ok, selectedRawTaskId]
  );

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
      agent?: AgentPCoreLaneSelection;
      raceAgents?: string[];
      model?: string;
      effort?: string;
      mode?: string;
      bypassDiet?: boolean;
      signal?: AbortSignal;
    }): Promise<AgentPCoreRunResponse> => {
      clearPhaseTimers();
      setRunningTask(true);
      setActiveTask(buildActiveCoreTask(opts));

      const toRunning = window.setTimeout(() => {
        setActiveTask((prev) =>
          prev && !prev.liveFeedback
            ? {
                ...prev,
                phase: 'running',
                progressRatio: Math.max(
                  prev.progressRatio,
                  computeRaceProgressRatio({
                    phase: 'running',
                    completedLanes: prev.completedLanes,
                    totalLanes: prev.totalLanes,
                  })
                ),
              }
            : prev
        );
      }, 650);
      const toVerifying = window.setTimeout(() => {
        setActiveTask((prev) =>
          prev && !prev.liveFeedback
            ? {
                ...prev,
                phase: 'verifying',
                progressRatio: Math.max(prev.progressRatio, 0.78),
              }
            : prev
        );
      }, 2400);
      phaseTimersRef.current = [toRunning, toVerifying];

      const effectiveAgent = opts.agent ?? pinnedLane;
      const effectiveModel = opts.model ?? (selectedModel !== 'default' ? selectedModel : undefined);
      const effectiveEffort = opts.effort ?? effort;
      const effectiveMode = opts.mode ?? sessionMode;

      const requestBody = JSON.stringify({
        prompt: opts.prompt,
        agent: effectiveAgent && effectiveAgent !== 'auto' ? effectiveAgent : undefined,
        raceAgents: opts.raceAgents,
        model: effectiveModel,
        effort: effectiveEffort,
        mode: effectiveMode,
        bypassDiet: opts.bypassDiet === true,
      });

      try {
        const resp = await fetch('/api/agent-p-core/run/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: requestBody,
          signal: opts.signal,
        });

        const contentType = resp.headers.get('content-type') || '';
        let finalRaw: unknown = null;

        if (contentType.includes('text/event-stream') && resp.body) {
          const reader = resp.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split('\n\n');
            buffer = blocks.pop() ?? '';

            for (const block of blocks) {
              if (!block.trim()) continue;
              let eventName = 'message';
              const dataLines: string[] = [];
              for (const line of block.split('\n')) {
                if (line.startsWith('event:')) {
                  eventName = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                  dataLines.push(line.slice(5).trim());
                }
              }
              if (dataLines.length === 0) continue;
              try {
                const parsed = JSON.parse(dataLines.join('\n')) as unknown;
                if (eventName === 'progress' && parsed && typeof parsed === 'object') {
                  setActiveTask((prev) =>
                    prev ? applyRaceProgressEvent(prev, parsed as AgentPCoreProgressEvent) : null
                  );
                } else if (eventName === 'result') {
                  finalRaw = parsed;
                }
              } catch {
                // ignore malformed SSE chunk
              }
            }
          }
        } else {
          finalRaw = await resp.json().catch(() => null);
        }

        const normalized = normalizeAgentPCoreRunResponse(finalRaw);
        setLastRun(normalized);
        if (normalized.ok) {
          void refreshHistory();
          void refreshStatusAndVitals();
        }
        return normalized;
      } catch (err) {
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        const failed: AgentPCoreRunResponse = {
          ok: false,
          available: !isAbort,
          mode: 'unavailable',
          reason: isAbort
            ? 'Run cancelled by user.'
            : err instanceof Error
              ? err.message
              : 'Could not connect to agent_p_core.',
        };
        setLastRun(failed);
        return failed;
      } finally {
        clearPhaseTimers();
        setActiveTask(null);
        setRunningTask(false);
      }
    },
    [clearPhaseTimers, effort, pinnedLane, refreshHistory, refreshStatusAndVitals, selectedModel, sessionMode]
  );

  const runHandoff = useCallback(async (): Promise<AgentPCoreHandoffResponse> => {
    setRunningHandoff(true);
    try {
      const resp = await fetch('/api/agent-p-core/handoff', { method: 'POST' });
      const data = (await resp.json()) as AgentPCoreHandoffResponse;
      setLastHandoff(data);
      void refreshStatusAndVitals();
      return data;
    } catch (err) {
      const failed: AgentPCoreHandoffResponse = {
        ok: false,
        available: false,
        summary: '',
        tokens_before: 0,
        tokens_after: 0,
        used_ollama: false,
        reason: err instanceof Error ? err.message : 'Handoff failed.',
      };
      setLastHandoff(failed);
      return failed;
    } finally {
      setRunningHandoff(false);
    }
  }, [refreshStatusAndVitals]);

  const runTrim = useCallback(async (): Promise<AgentPCoreTrimResponse> => {
    setRunningTrim(true);
    try {
      const data = await requestAgentPCoreTrim();
      setLastTrim(data);
      void refreshStatusAndVitals();
      return data;
    } finally {
      setRunningTrim(false);
    }
  }, [refreshStatusAndVitals]);

  const draftEvolveProposal = useCallback(async (): Promise<AgentPCoreProposalResponse> => {
    setDraftingProposal(true);
    try {
      const resp = await fetch('/api/agent-p-core/evolve/propose', { method: 'POST' });
      const data = (await resp.json()) as AgentPCoreProposalResponse;
      setLastProposal(data);
      return data;
    } catch (err) {
      const failed: AgentPCoreProposalResponse = {
        ok: false,
        available: false,
        reason: err instanceof Error ? err.message : 'Could not reach Ollama.',
      };
      setLastProposal(failed);
      return failed;
    } finally {
      setDraftingProposal(false);
    }
  }, []);

  // Load runtime status, prepaid quota, and recent runs immediately so Companion & Sidebar are live
  useEffect(() => {
    if (!hasLoadedInitialRef.current) {
      hasLoadedInitialRef.current = true;
      void refreshStatusAndVitals();
      void refreshHistory();
    }
  }, [refreshHistory, refreshStatusAndVitals]);

  // Lazy-load evolve when its sub-view becomes active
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
    sessionMode,
    setSessionMode,
    cycleSessionMode,
    effort,
    setEffort,
    selectedModel,
    setSelectedModel,
    availableModels,
    loadingModels,
    activeSubView,
    setActiveSubView,
    status,
    vitals,
    prepaidQuota,
    dietLedger,
    history,
    evolve,
    loadingStatus,
    loadingQuota,
    loadingDiet,
    quotaError,
    loadingHistory,
    loadingEvolve,
    runningTask,
    activeTask,
    runningHandoff,
    runningTrim,
    draftingProposal,
    lastRun,
    lastHandoff,
    lastTrim,
    lastProposal,
    selectedRawTaskId,
    rawPreview,
    loadingRaw,
    refreshStatusAndVitals,
    refreshPrepaidQuota,
    refreshDietStatus,
    mutateDietSettings,
    ingestDietSnapshot,
    mutatePrepaidQuota,
    refreshHistory,
    refreshEvolve,
    inspectRawLog,
    clearRawLog,
    runCoreTask,
    runHandoff,
    runTrim,
    draftEvolveProposal,
  };
}
