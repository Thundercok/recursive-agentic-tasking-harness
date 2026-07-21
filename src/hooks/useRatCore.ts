import { useCallback, useEffect, useRef, useState } from 'react';
import { readJsonBody } from '../engine/httpJson';
import { describeRunFailure } from './turnExecutionHelpers';
import {
  fetchDietStatus,
  fetchPrepaidQuota,
  fetchRatCoreModels,
  normalizeRatCoreDietSavings,
  normalizeRatCoreEvolve,
  normalizeRatCoreHistory,
  normalizeRatCoreRunResponse,
  normalizeRatCoreStatus,
  normalizeRatCoreVitals,
  requestRatCoreTrim,
  updateDietSettings,
  updatePrepaidQuota,
  type AgentSubView,
  type PrepaidQuotaSnapshot,
  type RatCoreDietSavings,
  type RatCoreEvolveReport,
  type RatCoreHandoffResponse,
  type RatCoreHistoryResponse,
  type RatCoreLaneSelection,
  type RatCoreModelOption,
  type RatCoreProposalResponse,
  type RatCoreRunResponse,
  type RatCoreStatus,
  type RatCoreTrimResponse,
  type RatCoreVitals,
  type RawLogPreview,
} from '../engine/ratCoreBridge';
import {
  applyRaceProgressEvent,
  buildActiveCoreTask,
  computeRaceProgressRatio,
  type ActiveCoreTask,
  type RatCoreProgressEvent,
} from '../engine/raceProgress';

export type RatCoreSessionMode = 'build' | 'plan' | 'architect' | 'ask';
export type RatCoreEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const RAT_CORE_MODES: readonly RatCoreSessionMode[] = ['build', 'plan', 'architect', 'ask'];
export const RAT_CORE_EFFORTS: readonly RatCoreEffortLevel[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

export interface UseRatCoreReturn {
  pinnedLane: RatCoreLaneSelection;
  setPinnedLane: (lane: RatCoreLaneSelection) => void;
  sessionMode: RatCoreSessionMode;
  setSessionMode: (mode: RatCoreSessionMode) => void;
  cycleSessionMode: () => RatCoreSessionMode;
  effort: RatCoreEffortLevel;
  setEffort: (effort: RatCoreEffortLevel) => void;
  selectedModel: string;
  setSelectedModel: (model: string) => void;
  availableModels: RatCoreModelOption[];
  loadingModels: boolean;

  activeSubView: AgentSubView;
  setActiveSubView: (view: AgentSubView) => void;

  status: RatCoreStatus | null;
  vitals: RatCoreVitals | null;
  prepaidQuota: PrepaidQuotaSnapshot | null;
  dietLedger: RatCoreDietSavings | null;
  history: RatCoreHistoryResponse | null;
  evolve: RatCoreEvolveReport | null;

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

  lastRun: RatCoreRunResponse | null;
  lastHandoff: RatCoreHandoffResponse | null;
  lastTrim: RatCoreTrimResponse | null;
  lastProposal: RatCoreProposalResponse | null;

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
    agent?: RatCoreLaneSelection;
    raceAgents?: string[];
    model?: string;
    effort?: string;
    mode?: string;
    bypassDiet?: boolean;
    signal?: AbortSignal;
  }) => Promise<RatCoreRunResponse>;
  runHandoff: () => Promise<RatCoreHandoffResponse>;
  runTrim: () => Promise<RatCoreTrimResponse>;
  draftEvolveProposal: () => Promise<RatCoreProposalResponse>;
}

export function useRatCore(active: boolean): UseRatCoreReturn {
  const [pinnedLane, setPinnedLane] = useState<RatCoreLaneSelection>('auto');
  const [sessionMode, setSessionMode] = useState<RatCoreSessionMode>('build');
  const [effort, setEffort] = useState<RatCoreEffortLevel>('medium');
  const [selectedModel, setSelectedModel] = useState<string>('default');
  const [availableModels, setAvailableModels] = useState<RatCoreModelOption[]>([
    { slug: 'default', label: 'default' },
  ]);
  const [loadingModels, setLoadingModels] = useState(false);

  const [activeSubView, setActiveSubView] = useState<AgentSubView>('run');

  const [status, setStatus] = useState<RatCoreStatus | null>(null);
  const [vitals, setVitals] = useState<RatCoreVitals | null>(null);
  const [prepaidQuota, setPrepaidQuota] = useState<PrepaidQuotaSnapshot | null>(null);
  const [dietLedger, setDietLedger] = useState<RatCoreDietSavings | null>(null);
  const [history, setHistory] = useState<RatCoreHistoryResponse | null>(null);
  const [evolve, setEvolve] = useState<RatCoreEvolveReport | null>(null);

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

  const [lastRun, setLastRun] = useState<RatCoreRunResponse | null>(null);
  const [lastHandoff, setLastHandoff] = useState<RatCoreHandoffResponse | null>(null);
  const [lastTrim, setLastTrim] = useState<RatCoreTrimResponse | null>(null);
  const [lastProposal, setLastProposal] = useState<RatCoreProposalResponse | null>(null);

  const [selectedRawTaskId, setSelectedRawTaskId] = useState<string | null>(null);
  const [rawPreview, setRawPreview] = useState<RawLogPreview | null>(null);
  const [loadingRaw, setLoadingRaw] = useState(false);

  const hasLoadedInitialRef = useRef(false);
  const phaseTimersRef = useRef<number[]>([]);

  const cycleSessionMode = useCallback((): RatCoreSessionMode => {
    let next: RatCoreSessionMode = 'build';
    setSessionMode((prev) => {
      const idx = RAT_CORE_MODES.indexOf(prev);
      next = RAT_CORE_MODES[(idx + 1) % RAT_CORE_MODES.length];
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
    const normalized = normalizeRatCoreDietSavings(raw);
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
        fetch('/api/rat-core/status').then((r) => r.json()).catch(() => null),
        fetch('/api/rat-core/vitals').then((r) => r.json()).catch(() => null),
        fetchPrepaidQuota(),
        fetchDietStatus(),
      ]);
      const normStatus = normalizeRatCoreStatus(statusRes);
      setStatus(normStatus);
      setVitals(normalizeRatCoreVitals(vitalsRes));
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

  // Sync live model catalog from rat whenever active lane changes
  const effectiveModelAgent =
    pinnedLane !== 'auto'
      ? pinnedLane
      : status?.route?.agent || 'agy-claude';

  useEffect(() => {
    let cancelled = false;
    setLoadingModels(true);
    setSelectedModel('default');
    void fetchRatCoreModels(effectiveModelAgent)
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
        const resp = await fetch(`/api/rat-core/raw?taskId=${encodeURIComponent(taskId)}`);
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
      agent?: RatCoreLaneSelection;
      raceAgents?: string[];
      model?: string;
      effort?: string;
      mode?: string;
      bypassDiet?: boolean;
      signal?: AbortSignal;
    }): Promise<RatCoreRunResponse> => {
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
        const resp = await fetch('/api/rat-core/run/stream', {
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
                    prev ? applyRaceProgressEvent(prev, parsed as RatCoreProgressEvent) : null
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

        const normalized = normalizeRatCoreRunResponse(finalRaw, {
          httpStatus: resp.status,
          streamed: contentType.includes('text/event-stream'),
        });
        setLastRun(normalized);
        if (normalized.ok) {
          void refreshHistory();
          void refreshStatusAndVitals();
        }
        return normalized;
      } catch (err) {
        // A dropped connection reads "Failed to fetch" in the browser; say what it means instead.
        const { aborted, reason } = describeRunFailure(err);
        const failed: RatCoreRunResponse = {
          ok: false,
          available: !aborted,
          mode: 'unavailable',
          reason,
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

  const runHandoff = useCallback(async (): Promise<RatCoreHandoffResponse> => {
    setRunningHandoff(true);
    try {
      const resp = await fetch('/api/rat-core/handoff', { method: 'POST' });
      const body = await readJsonBody<Partial<RatCoreHandoffResponse>>(resp);
      const data: RatCoreHandoffResponse = {
        ok: Boolean(body?.ok),
        available: Boolean(body?.available ?? body),
        summary: typeof body?.summary === 'string' ? body.summary : '',
        tokens_before: Math.max(0, Number(body?.tokens_before) || 0),
        tokens_after: Math.max(0, Number(body?.tokens_after) || 0),
        new_chat_id: typeof body?.new_chat_id === 'string' ? body.new_chat_id : undefined,
        used_ollama: Boolean(body?.used_ollama),
        reason:
          typeof body?.reason === 'string'
            ? body.reason
            : body
              ? undefined
              : `the server answered HTTP ${resp.status} without a result`,
      };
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
        reason: err instanceof Error ? err.message : 'Handoff failed.',
      };
      setLastHandoff(failed);
      return failed;
    } finally {
      setRunningHandoff(false);
    }
  }, [refreshStatusAndVitals]);

  const runTrim = useCallback(async (): Promise<RatCoreTrimResponse> => {
    setRunningTrim(true);
    try {
      const data = await requestRatCoreTrim();
      setLastTrim(data);
      void refreshStatusAndVitals();
      return data;
    } finally {
      setRunningTrim(false);
    }
  }, [refreshStatusAndVitals]);

  const draftEvolveProposal = useCallback(async (): Promise<RatCoreProposalResponse> => {
    setDraftingProposal(true);
    try {
      const resp = await fetch('/api/rat-core/evolve/propose', { method: 'POST' });
      const data = (await readJsonBody<RatCoreProposalResponse>(resp)) ?? {
        ok: false,
        available: false,
        reason: `The server answered HTTP ${resp.status} without a proposal.`,
      };
      setLastProposal(data);
      return data;
    } catch (err) {
      const failed: RatCoreProposalResponse = {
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
