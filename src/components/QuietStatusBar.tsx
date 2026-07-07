import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
} from 'lucide-react';
import {
  RAT_CORE_LANES,
  formatQuotaCompact,
  type PrepaidQuotaSnapshot,
  type RatCoreLaneSelection,
  type RatCoreRunResponse,
  type RatCoreStatus,
} from '../engine/ratCoreBridge';
import type { ContextHealthSnapshot } from '../engine/contextHealth';
import {
  formatElapsedSeconds,
  getCorePhaseShort,
  getLaneAccent,
  type ActiveCoreTask,
} from '../engine/raceProgress';

interface QuietStatusBarProps {
  pinnedLane: RatCoreLaneSelection;
  onChangeLane: (lane: RatCoreLaneSelection) => void;
  status: RatCoreStatus | null;
  contextHealth: ContextHealthSnapshot;
  prepaidQuota: PrepaidQuotaSnapshot | null;
  loadingQuota: boolean;
  quotaError: string | null;
  onUpdatePrepaidQuota: (payload: {
    balanceTokens?: number;
    topUpTokens?: number;
    resetUsage?: boolean;
  }) => void;
  activeTask: ActiveCoreTask | null;
  lastRun: RatCoreRunResponse | null;
  runningHandoff: boolean;
  refreshing: boolean;
  onRunHandoff: () => void;
  onRefresh: () => void;
  onNewConversation: () => void;
  onOpenVitals: () => void;
  onOpenAgentRun: () => void;
}

const BALANCE_PRESETS = [
  { label: '100k', tokens: 100_000 },
  { label: '250k', tokens: 250_000 },
  { label: '1M', tokens: 1_000_000 },
] as const;

function formatTokenShort(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) {
    const val = tokens / 1_000_000;
    return `${val >= 10 ? val.toFixed(0) : val.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1_000) {
    const val = tokens / 1_000;
    return `${val >= 100 ? val.toFixed(0) : val.toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(Math.round(tokens));
}

export function QuietStatusBar({
  pinnedLane,
  onChangeLane,
  status,
  contextHealth,
  prepaidQuota,
  loadingQuota,
  quotaError,
  onUpdatePrepaidQuota,
  activeTask,
  lastRun,
  runningHandoff,
  refreshing,
  onRunHandoff,
  onRefresh,
  onNewConversation,
  onOpenVitals,
  onOpenAgentRun,
}: QuietStatusBarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Live elapsed timer tick only while a core task / race is executing
  useEffect(() => {
    if (!activeTask) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [activeTask]);

  useEffect(() => {
    if (!popoverOpen) return;
    function handleOutside(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setPopoverOpen(false);
    }
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [popoverOpen]);

  const activeRuntime =
    pinnedLane === 'auto'
      ? status?.runtimes.find((r) => r.name === status.route?.agent) ??
        status?.runtimes.find((r) => r.available)
      : status?.runtimes.find(
          (r) => r.name === (pinnedLane === 'agy-cheap' ? 'agy-gemini' : pinnedLane)
        );

  const runtimeLabel = activeRuntime ? formatQuotaCompact(activeRuntime) : 'off';

  const quotaPct = prepaidQuota ? prepaidQuota.usagePct : 0;
  const quotaRatio = Math.max(
    prepaidQuota && prepaidQuota.usedTokens > 0 ? 0.04 : 0,
    Math.min(1, quotaPct / 100)
  );
  const quotaLevel = prepaidQuota?.level ?? 'healthy';

  const quotaToneClass =
    quotaLevel === 'critical'
      ? 'text-[var(--danger)]'
      : quotaLevel === 'warning'
        ? 'text-[var(--warn)]'
        : 'text-[var(--ok)]';

  const quotaStatusWord =
    quotaLevel === 'critical' ? 'limit' : quotaLevel === 'warning' ? 'low' : 'prepaid';

  const quotaBarFill =
    quotaLevel === 'critical'
      ? 'linear-gradient(90deg, var(--marigold) 0%, var(--danger) 100%)'
      : quotaLevel === 'warning'
        ? 'linear-gradient(90deg, var(--ok) 0%, var(--marigold) 100%)'
        : 'linear-gradient(90deg, var(--accent) 0%, var(--ok) 100%)';

  const isAgentRacing = Boolean(activeTask?.isRace);
  const agentRacePhaseLabel = activeTask ? getCorePhaseShort(activeTask.phase) : null;

  const hasCompletedRace =
    !activeTask &&
    Boolean(lastRun?.ok && lastRun.candidates && lastRun.candidates.length > 1 && lastRun.winner);

  return (
    <div
      data-testid="quiet-status-bar"
      className="relative flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-[var(--hairline)] px-4 py-1.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)] sm:px-5"
    >
      {/* Left: quiet lane readout · backend Prepaid Quota Consumption Bar · active race beacon */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <div
          data-testid="status-agent-pill"
          data-racing={isAgentRacing ? 'true' : 'false'}
          className={`relative inline-flex items-center gap-1.5 overflow-hidden rounded-full px-2 py-0.5 transition-colors duration-150 ${
            isAgentRacing
              ? 'bg-[var(--accent-subtle)]/75 text-[var(--ink)]'
              : 'hover:bg-[var(--bg-elevated)]/70'
          }`}
        >
          {isAgentRacing && (
            <span
              aria-hidden="true"
              className="relative inline-flex h-2 w-2 shrink-0 items-center justify-center"
            >
              <span className="rat-verify-ripple absolute inset-0 rounded-full bg-[var(--accent)]" />
              <span className="relative h-1.5 w-1.5 rounded-full bg-[var(--marigold)]" />
            </span>
          )}

          <label className="relative inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--ink)] transition-colors duration-150 hover:text-[var(--accent)]">
            <span className="sr-only">Agent routing lane</span>
            <span>{pinnedLane}</span>
            <ChevronDown className="h-3 w-3 opacity-55" aria-hidden="true" />
            <select
              aria-label="Agent routing lane"
              data-testid="status-lane-select"
              value={pinnedLane}
              onChange={(e) => onChangeLane(e.target.value as RatCoreLaneSelection)}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            >
              <option value="auto">auto</option>
              {RAT_CORE_LANES.map((lane) => (
                <option key={lane} value={lane}>
                  {lane}
                </option>
              ))}
            </select>
          </label>

          <span aria-hidden="true" className="opacity-30">
            ·
          </span>

          <button
            type="button"
            onClick={isAgentRacing ? onOpenAgentRun : onOpenVitals}
            title={
              isAgentRacing
                ? `Active race (${activeTask?.lanes.join(' vs ')}) · ${agentRacePhaseLabel}`
                : 'Open runtime quotas & vitals'
            }
            className={`transition-colors duration-150 hover:text-[var(--ink)] cursor-pointer ${
              isAgentRacing ? 'font-medium text-[var(--accent)]' : 'text-[var(--muted)]'
            }`}
          >
            {isAgentRacing ? `${runtimeLabel} · ${agentRacePhaseLabel}` : runtimeLabel}
          </button>

          {/* Subtle rat-race-beacon progress bar synced with active multi-agent race */}
          {isAgentRacing && (
            <span
              aria-hidden="true"
              data-testid="agent-pill-race-beacon"
              className="pointer-events-none absolute inset-x-1.5 bottom-0 h-[2px] overflow-hidden rounded-full bg-[var(--accent)]/15"
            >
              <span
                className="rat-race-beacon block h-full w-[55%] rounded-full"
                style={{
                  background:
                    'linear-gradient(90deg, var(--accent) 0%, var(--marigold) 55%, var(--accent) 100%)',
                }}
              />
            </span>
          )}
        </div>

        <span aria-hidden="true" className="h-3 w-px bg-[var(--border)]" />

        {/* Backend-Driven Prepaid Quota Consumption Bar + Popover */}
        <div ref={popoverRef} className="relative">
          <button
            type="button"
            data-testid="prepaid-quota-indicator"
            data-quota-level={quotaLevel}
            aria-expanded={popoverOpen}
            aria-label={
              prepaidQuota
                ? `Prepaid quota: ${formatTokenShort(prepaidQuota.usedTokens)} of ${formatTokenShort(prepaidQuota.balanceTokens)} tokens used (${prepaidQuota.usagePct}%)`
                : 'Prepaid quota status'
            }
            onClick={() => setPopoverOpen((v) => !v)}
            className="inline-flex items-center gap-2 rounded-full px-2 py-0.5 transition-colors duration-150 hover:bg-[var(--bg-elevated)]/80 active:scale-[0.985] cursor-pointer whitespace-nowrap"
          >
            {loadingQuota && !prepaidQuota ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-1.5 w-14 overflow-hidden rounded-full bg-[var(--border)]/70"
                >
                  <span className="block h-full w-1/2 animate-pulse rounded-full bg-[var(--muted)]/40" />
                </span>
                <span className="text-[var(--muted)]">syncing…</span>
              </>
            ) : !prepaidQuota && quotaError ? (
              <span className="text-[var(--muted)]">{quotaError}</span>
            ) : (
              <>
                <span
                  data-testid="prepaid-quota-bar"
                  aria-hidden="true"
                  className="relative h-[5px] w-16 overflow-hidden rounded-full bg-[var(--border)]/85"
                >
                  <span
                    data-testid="prepaid-quota-fill"
                    className="block h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                    style={{
                      transform: `scaleX(${quotaRatio})`,
                      background: quotaBarFill,
                    }}
                  />
                </span>

                <span className={`font-medium ${quotaToneClass}`}>
                  {quotaStatusWord}
                </span>

                <span
                  data-testid="prepaid-quota-readout"
                  className="text-[var(--ink-secondary)]"
                >
                  {formatTokenShort(prepaidQuota?.usedTokens ?? 0)}/
                  {formatTokenShort(prepaidQuota?.balanceTokens ?? 250_000)}
                </span>
              </>
            )}
          </button>

          {/* Clean Warm-Paper Prepaid Quota Popover */}
          {popoverOpen && (
            <div
              role="dialog"
              aria-label="Prepaid quota details"
              data-testid="prepaid-quota-popover"
              className="rat-paper-sheet rat-popover-in absolute left-0 top-full z-40 mt-2 w-[312px] space-y-2.5 rounded-[20px] p-3.5 font-sans text-[12px] text-[var(--ink)] shadow-[0_14px_32px_rgba(42,35,27,0.16)]"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-hand text-[19px] leading-none text-[var(--ink)]">
                  Prepaid Quota
                </span>
                <span className={`font-mono-tabular text-[11px] font-medium ${quotaToneClass}`}>
                  {prepaidQuota ? `${formatTokenShort(prepaidQuota.remainingTokens)} left` : 'offline'}
                </span>
              </div>

              {/* Full-width consumption bar */}
              <div className="space-y-1.5">
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--border)]/85">
                  <div
                    className="h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                    style={{
                      transform: `scaleX(${quotaRatio})`,
                      background: quotaBarFill,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono-tabular text-[11px] text-[var(--ink-secondary)]">
                  <span>
                    {(prepaidQuota?.usedTokens ?? 0).toLocaleString()} used
                  </span>
                  <span>
                    {quotaPct}% of {(prepaidQuota?.balanceTokens ?? 250_000).toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Clean hairline usage breakdown */}
              <div className="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)] font-mono-tabular text-[11px]">
                <div className="flex items-center justify-between py-1.5">
                  <span className="text-[var(--muted)]">Chat stream</span>
                  <span className="text-[var(--ink)]">
                    {formatTokenShort(prepaidQuota?.breakdown.chat ?? 0)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-1.5">
                  <span className="text-[var(--muted)]">Agent runs</span>
                  <span className="text-[var(--ink)]">
                    {formatTokenShort(prepaidQuota?.breakdown.agent ?? 0)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-1.5">
                  <span className="text-[var(--muted)]">Docs Q&amp;A · Translate</span>
                  <span className="text-[var(--ink)]">
                    {formatTokenShort(
                      (prepaidQuota?.breakdown.qa ?? 0) +
                        (prepaidQuota?.breakdown.translate ?? 0)
                    )}
                  </span>
                </div>
                {prepaidQuota?.creditsRemaining != null && (
                  <div className="flex items-center justify-between py-1.5">
                    <span className="text-[var(--muted)]">Core credits</span>
                    <span className="text-[var(--ink)]">
                      {prepaidQuota.creditsRemaining.toLocaleString()}
                    </span>
                  </div>
                )}
              </div>

              {/* Balance preset & top-up controls */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--muted)]">Balance cap</span>
                  <div className="inline-flex items-center gap-0.5 rounded-full bg-[var(--bg-elevated)] p-0.5 font-mono-tabular text-[10.5px]">
                    {BALANCE_PRESETS.map((preset) => {
                      const active = prepaidQuota?.balanceTokens === preset.tokens;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          disabled={loadingQuota}
                          data-testid={`quota-preset-${preset.label}`}
                          onClick={() =>
                            onUpdatePrepaidQuota({ balanceTokens: preset.tokens })
                          }
                          className={`rounded-full px-2 py-0.5 transition-colors duration-150 cursor-pointer ${
                            active
                              ? 'bg-[var(--sticker)] font-medium text-[var(--ink)] shadow-2xs'
                              : 'text-[var(--muted)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <button
                    type="button"
                    disabled={loadingQuota}
                    data-testid="quota-topup-btn"
                    onClick={() => onUpdatePrepaidQuota({ topUpTokens: 100_000 })}
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--accent)] transition-colors duration-150 hover:bg-[var(--accent-subtle)]/70 active:scale-[0.98] disabled:opacity-45 cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    <span>100k balance</span>
                  </button>

                  <button
                    type="button"
                    disabled={loadingQuota || (prepaidQuota?.usedTokens ?? 0) === 0}
                    data-testid="quota-reset-btn"
                    onClick={() => onUpdatePrepaidQuota({ resetUsage: true })}
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] active:scale-[0.98] disabled:opacity-40 cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset cycle</span>
                  </button>
                </div>
              </div>

              {/* Quiet session footer */}
              <div className="flex items-center justify-between gap-2 border-t border-[var(--hairline)] pt-2.5 text-[11px] text-[var(--muted)]">
                <span className="min-w-0 truncate font-mono-tabular whitespace-nowrap">
                  {contextHealth.turnCount}{' '}
                  {contextHealth.turnCount === 1 ? 'turn' : 'turns'} ·{' '}
                  {prepaidQuota?.model ?? 'gemini-4-hydrogen'}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPopoverOpen(false);
                      onNewConversation();
                    }}
                    className="rounded-full px-2 py-0.5 text-[var(--ink-secondary)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    new
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPopoverOpen(false);
                      onRunHandoff();
                    }}
                    className="rounded-full px-2 py-0.5 font-mono-tabular text-[var(--accent)] transition-colors duration-150 hover:bg-[var(--accent-subtle)]/70 cursor-pointer"
                  >
                    /handoff
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Live Race & Verification Progress Pulse inside the Status Bar */}
        {activeTask && (
          <button
            type="button"
            data-testid="status-race-pulse"
            onClick={onOpenAgentRun}
            title="Inspect live verification & race progress in Agent Workbench"
            className="inline-flex items-center gap-1.5 rounded-full border-[1.4px] border-[var(--line)] bg-[var(--accent-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink)] shadow-[0_1.5px_0_rgba(58,49,39,0.1)] transition-transform duration-150 hover:-translate-y-0.5 active:scale-[0.98] cursor-pointer"
          >
            <span className="relative inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center">
              <span
                aria-hidden="true"
                className="rat-verify-ripple absolute inset-0 rounded-full bg-[var(--accent)]"
              />
              <span
                aria-hidden="true"
                className="relative h-2 w-2 rounded-full border border-[var(--line)] bg-[var(--marigold)]"
              />
            </span>

            <svg
              width="24"
              height="10"
              viewBox="0 0 24 10"
              fill="none"
              aria-hidden="true"
              className="shrink-0"
            >
              <path
                d="M1 5 Q 4 1.5, 7 5 T 13 5 T 19 5 T 23 5"
                stroke="var(--accent)"
                strokeWidth="1.9"
                strokeLinecap="round"
                className="rat-wave-flow"
              />
            </svg>

            <span className="whitespace-nowrap">
              {activeTask.isRace ? `race ${activeTask.lanes.length}` : activeTask.lanes[0]}
            </span>

            <span aria-hidden="true" className="opacity-45">
              ·
            </span>

            <span className="whitespace-nowrap text-[var(--accent)]">
              {getCorePhaseShort(activeTask.phase)}…
            </span>

            {activeTask.isRace && (
              <span aria-hidden="true" className="hidden items-center gap-1 sm:inline-flex">
                {activeTask.lanes.map((lane, idx) => {
                  const accent = getLaneAccent(idx);
                  return (
                    <span
                      key={lane}
                      className="h-1.5 w-1.5 rounded-full border border-[var(--line)]/55"
                      style={{ backgroundColor: accent.dot }}
                    />
                  );
                })}
              </span>
            )}

            <span className="text-[10.5px] text-[var(--ink-secondary)]">
              {formatElapsedSeconds(activeTask.startedAt, nowMs)}
            </span>
          </button>
        )}

        {/* Quiet post-race verdict chip when idle */}
        {hasCompletedRace && lastRun?.winner && (
          <button
            type="button"
            data-testid="status-last-race"
            onClick={onOpenAgentRun}
            className="rat-soft-chip inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] text-[var(--ink-secondary)] transition-colors duration-150 hover:border-[var(--border-ink)] hover:text-[var(--ink)] cursor-pointer"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                lastRun.winner.verdict === 'verified'
                  ? 'bg-[var(--ok)]'
                  : lastRun.winner.verdict === 'rejected'
                    ? 'bg-[var(--danger)]'
                    : 'bg-[var(--marigold)]'
              }`}
            />
            <span>
              race {lastRun.winner.agent} ({lastRun.winner.verdict})
            </span>
          </button>
        )}
      </div>

      {/* Right: quiet /handoff + refresh */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="status-handoff-btn"
          disabled={runningHandoff}
          onClick={onRunHandoff}
          title="Compress active session context (0 cloud quota)"
          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[var(--ink-secondary)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] active:scale-[0.98] disabled:opacity-45 cursor-pointer"
        >
          {runningHandoff ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Scissors className="h-3 w-3 text-[var(--accent)]" />
          )}
          <span>/handoff</span>
        </button>

        <button
          type="button"
          data-testid="status-refresh-btn"
          disabled={refreshing}
          onClick={onRefresh}
          aria-label="Refresh status, quota, and vitals"
          title="Refresh runtimes, prepaid quota & vitals"
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] active:scale-[0.95] disabled:opacity-45 cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>
    </div>
  );
}
