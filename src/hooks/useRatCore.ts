import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { readJsonBody } from '../engine/httpJson';
import { describeRunFailure } from './turnExecutionHelpers';
import {
  fetchRatCoreModels,
  normalizeRatCoreHistory,
  normalizeRatCoreRunResponse,
  normalizeRatCoreStatus,
  requestRatCoreTrim,
  type AgentSubView,
  type RatCoreHandoffResponse,
  type RatCoreHistoryResponse,
  type RatCoreLaneSelection,
  type RatCoreModelOption,
  type RatCoreRunResponse,
  type RatCoreStatus,
  type RatCoreTrimResponse,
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
  history: RatCoreHistoryResponse | null;

  loadingStatus: boolean;
  loadingHistory: boolean;
  runningTask: boolean;
  activeTask: ActiveCoreTask | null;
  runningHandoff: boolean;
  runningTrim: boolean;

  lastRun: RatCoreRunResponse | null;
  lastHandoff: RatCoreHandoffResponse | null;
  lastTrim: RatCoreTrimResponse | null;

  selectedRawTaskId: string | null;
  rawPreview: RawLogPreview | null;
  loadingRaw: boolean;

  refreshStatusAndVitals: () => Promise<void>;
  refreshHistory: () => Promise<void>;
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
  const [history, setHistory] = useState<RatCoreHistoryResponse | null>(null);

  const [loadingStatus, setLoadingStatus] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [runningTask, setRunningTask] = useState(false);
  const [activeTask, setActiveTask] = useState<ActiveCoreTask | null>(null);
  const [runningHandoff, setRunningHandoff] = useState(false);
  const [runningTrim, setRunningTrim] = useState(false);

  const [lastRun, setLastRun] = useState<RatCoreRunResponse | null>(null);
  const [lastHandoff, setLastHandoff] = useState<RatCoreHandoffResponse | null>(null);
  const [lastTrim, setLastTrim] = useState<RatCoreTrimResponse | null>(null);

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

  const refreshStatusAndVitals = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const statusRes = await apiFetch('/api/rat-core/status').then((r) => r.json()).catch(() => null);
      setStatus(normalizeRatCoreStatus(statusRes));
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const data = await apiFetch('/api/rat-core/history?limit=30')
        .then((r) => r.json())
        .catch(() => null);
      setHistory(normalizeRatCoreHistory(data));
    } finally {
      setLoadingHistory(false);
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

  // The task whose raw log was asked for last: a slower answer for an earlier click must not show under it.
  const rawRequestRef = useRef<string | null>(null);
  const inspectRawLog = useCallback(
    async (taskId: string) => {
      if (selectedRawTaskId === taskId && rawPreview?.ok) {
        rawRequestRef.current = null;
        setSelectedRawTaskId(null);
        setRawPreview(null);
        return;
      }
      rawRequestRef.current = taskId;
      setSelectedRawTaskId(taskId);
      setLoadingRaw(true);
      setRawPreview(null);
      try {
        const resp = await apiFetch(`/api/rat-core/raw?taskId=${encodeURIComponent(taskId)}`);
        const data = (await resp.json()) as RawLogPreview;
        if (rawRequestRef.current === taskId) setRawPreview(data);
      } catch (err) {
        if (rawRequestRef.current === taskId) {
          setRawPreview({
            ok: false,
            error: err instanceof Error ? err.message : 'Could not read raw log.',
          });
        }
      } finally {
        if (rawRequestRef.current === taskId) setLoadingRaw(false);
      }
    },
    [rawPreview?.ok, selectedRawTaskId]
  );

  const clearRawLog = useCallback(() => {
    rawRequestRef.current = null;
    setLoadingRaw(false);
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
        const resp = await apiFetch('/api/rat-core/run/stream', {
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
      const resp = await apiFetch('/api/rat-core/handoff', { method: 'POST' });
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

  // Load runtime status and recent runs immediately so Companion & Sidebar are live
  useEffect(() => {
    if (!hasLoadedInitialRef.current) {
      hasLoadedInitialRef.current = true;
      void refreshStatusAndVitals();
      void refreshHistory();
    }
  }, [refreshHistory, refreshStatusAndVitals]);

  // Lazy-load history when its sub-view becomes active
  useEffect(() => {
    if (!active) return;
    if (activeSubView === 'history' && history === null) {
      void refreshHistory();
    }
  }, [active, activeSubView, history, refreshHistory]);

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
    history,
    loadingStatus,
    loadingHistory,
    runningTask,
    activeTask,
    runningHandoff,
    runningTrim,
    lastRun,
    lastHandoff,
    lastTrim,
    selectedRawTaskId,
    rawPreview,
    loadingRaw,
    refreshStatusAndVitals,
    refreshHistory,
    inspectRawLog,
    clearRawLog,
    runCoreTask,
    runHandoff,
    runTrim,
  };
}
