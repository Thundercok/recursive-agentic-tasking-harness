import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Minimize2,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { SunMoonToggle } from './SunMoonToggle';
import type { ContextHealthSnapshot } from '../engine/contextHealth';
import {
  formatQuotaCompact,
  resolveActiveRuntime,
  type PrepaidQuotaSnapshot,
  type RatCoreLaneSelection,
  type RatCoreRunResponse,
  type RatCoreStatus,
} from '../engine/ratCoreBridge';
import {
  computeRaceProgressRatio,
  formatElapsedSeconds,
  getCorePhaseShort,
  getLaneAccent,
  type ActiveCoreTask,
} from '../engine/raceProgress';

interface QuietStatusBarProps {
  projectName: string;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  status: RatCoreStatus | null;
  pinnedLane: RatCoreLaneSelection;
  prepaidQuota: PrepaidQuotaSnapshot | null;
  loadingQuota: boolean;
  quotaError: string | null;
  onMutatePrepaidQuota: (payload: {
    balanceTokens?: number;
    topUpTokens?: number;
    resetUsage?: boolean;
  }) => Promise<void>;
  contextHealth: ContextHealthSnapshot;
  activeTask: ActiveCoreTask | null;
  lastRun: RatCoreRunResponse | null;
  runningHandoff: boolean;
  runningTrim?: boolean;
  refreshing: boolean;
  theme: 'light' | 'dark';
  onSetTheme: (next: 'light' | 'dark') => void;
  onOpenPalette: () => void;
  onOpenVitals: () => void;
  onOpenAgentRun: () => void;
  onRunHandoff: () => void;
  onRunTrim?: () => void;
  onRefresh: () => void;
  onNewConversation: () => void;
  onFoldToCompanion: () => void;
}

const PRESET_BALANCES = [
  { label: '100k', value: 100_000 },
  { label: '250k', value: 250_000 },
  { label: '1M', value: 1_000_000 },
];

function formatTokenShort(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function QuietStatusBar({
  projectName,
  sidebarOpen,
  onToggleSidebar,
  status,
  pinnedLane,
  prepaidQuota,
  loadingQuota,
  quotaError,
  onMutatePrepaidQuota,
  contextHealth,
  activeTask,
  lastRun,
  runningHandoff,
  runningTrim = false,
  refreshing,
  theme,
  onSetTheme,
  onOpenPalette,
  onOpenVitals,
  onOpenAgentRun,
  onRunHandoff,
  onRunTrim,
  onRefresh,
  onNewConversation,
  onFoldToCompanion,
}: QuietStatusBarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!activeTask) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [activeTask]);

  useEffect(() => {
    if (!popoverOpen) return;
    function onDocClick(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setPopoverOpen(false);
    }
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [popoverOpen]);

  const activeRuntime = resolveActiveRuntime(status, pinnedLane);
  const activeQuotaLabel = activeRuntime
    ? formatQuotaCompact(activeRuntime) === 'off'
      ? 'offline'
      : formatQuotaCompact(activeRuntime)
    : null;
  const activeRuntimeName = activeRuntime
    ? activeRuntime.name
    : pinnedLane === 'auto'
      ? status?.route?.agent || 'auto'
      : pinnedLane;

  const isAgentActive = Boolean(activeTask);
  const isRaceActive = Boolean(activeTask?.isRace);
  const raceProgressRatio = activeTask
    ? Math.max(
        activeTask.progressRatio,
        computeRaceProgressRatio({
          phase: activeTask.phase,
          completedLanes: activeTask.completedLanes,
          totalLanes: activeTask.totalLanes,
        })
      )
    : 0;
  const phaseLabel = activeTask ? getCorePhaseShort(activeTask.phase) : '';
  const hasCompletedRace = Boolean(!activeTask && lastRun?.mode === 'race' && lastRun.winner);

  const usagePct = prepaidQuota?.usagePct ?? 0;
  const quotaRatio = Math.max(0, Math.min(1, usagePct / 100));
  const quotaLevel: 'healthy' | 'warning' | 'critical' =
    usagePct >= 90 ? 'critical' : usagePct >= 70 ? 'warning' : 'healthy';

  const quotaToneClass =
    quotaLevel === 'critical'
      ? 'text-[var(--danger)]'
      : quotaLevel === 'warning'
        ? 'text-[var(--warn)]'
        : 'text-[var(--ok)]';

  const quotaBarFill =
    quotaLevel === 'critical'
      ? 'linear-gradient(90deg, var(--marigold) 0%, var(--danger) 100%)'
      : quotaLevel === 'warning'
        ? 'linear-gradient(90deg, var(--ok) 0%, var(--marigold) 100%)'
        : 'var(--ok)';

  const quotaStatusWord =
    quotaLevel === 'critical'
      ? 'low'
      : quotaLevel === 'warning'
        ? 'watching'
        : 'prepaid';

  const coreHealth = status?.chat_health ?? null;
  const dietSavings = status?.diet_savings ?? null;

  return (
    <header
      data-testid="quiet-status-bar"
      className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-dashed border-[var(--border-ink)]/65 bg-[var(--bg-surface)] px-3.5 text-[12px] sm:px-4"
    >
      {/* Zone 1 (Left): Sidebar toggle + Hand-labeled Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
        {!sidebarOpen && (
          <button
            type="button"
            data-testid="sidebar-expand-btn"
            onClick={onToggleSidebar}
            aria-label="Open sidebar"
            title="Open sidebar (⌘B)"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>
        )}

        {!sidebarOpen && (
          <>
            <span className="font-hand text-[21px] leading-none text-[var(--ink)]">
              rat desk
            </span>
            <span aria-hidden="true" className="text-[var(--border-ink)]">
              /
            </span>
          </>
        )}
        <span
          className={`max-w-[220px] truncate font-hand text-[17.5px] leading-none ${
            sidebarOpen ? 'text-[var(--ink)]' : 'text-[var(--ink-secondary)]'
          }`}
        >
          {projectName}
        </span>
      </div>

      {/* Zone 2 (Center): Unified Runtime/Race Indicator + Backend Prepaid Quota Meter */}
      <div className="flex min-w-0 items-center gap-2.5">
        {/* Agent / Active Race Status Pill with live dual-layer rat-race-beacon */}
        <div
          data-testid="status-agent-pill"
          data-racing={isRaceActive ? 'true' : 'false'}
          data-active={isAgentActive ? 'true' : 'false'}
          className={`relative inline-flex items-center gap-1.5 rounded-lg px-2 py-1 transition-colors ${
            isAgentActive
              ? 'border border-[var(--accent)]/40 bg-[var(--accent-subtle)]/70 pb-1.5'
              : 'hover:bg-[var(--bg-elevated)]'
          }`}
        >
          {isAgentActive && activeTask ? (
            <button
              type="button"
              data-testid="status-race-pulse"
              onClick={onOpenAgentRun}
              title={
                activeTask.phaseDetail
                  ? `${activeTask.phaseDetail} — click to inspect`
                  : `${isRaceActive ? 'Active multi-agent race' : 'Active run'} (${phaseLabel})`
              }
              className="inline-flex items-center gap-1.5 text-[var(--ink)] cursor-pointer whitespace-nowrap"
            >
              <span className="font-hand text-[15.5px] leading-none text-[var(--accent)]">
                {isRaceActive ? (
                  <>
                    race{' '}
                    <span className="font-mono-tabular text-[11.5px]">{activeTask.lanes.length}</span>
                  </>
                ) : (
                  activeTask.lanes[0] || 'run'
                )}
              </span>
              <span aria-hidden="true" className="text-[var(--border-ink)]">
                ·
              </span>
              <span className="max-w-[130px] truncate font-hand text-[14.5px] leading-none text-[var(--ink-secondary)]">
                {activeTask.phaseDetail || phaseLabel}
              </span>

              {activeTask.lanes.length > 0 && (
                <span
                  aria-label="Active lane statuses"
                  className="inline-flex items-center gap-1 pl-0.5"
                >
                  {activeTask.lanes.map((lane, idx) => {
                    const laneState = activeTask.laneStates[lane];
                    const accent = getLaneAccent(idx);
                    const isDone = laneState?.status === 'done';
                    const isError = laneState?.status === 'error';
                    const isPulsing = !isDone && !isError;
                    const dotColor = isError
                      ? 'var(--danger)'
                      : isDone
                        ? 'var(--ok)'
                        : accent.dot;
                    return (
                      <span
                        key={lane}
                        title={`${lane}: ${laneState?.status ?? activeTask.phase}`}
                        className={`h-1.5 w-1.5 rounded-full transition-colors duration-200 ${
                          isPulsing ? 'rat-lane-dot-pulse' : ''
                        }`}
                        style={{
                          backgroundColor: dotColor,
                          animationDelay: `${idx * 180}ms`,
                        }}
                      />
                    );
                  })}
                </span>
              )}

              <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--muted)]">
                {formatElapsedSeconds(activeTask.startedAt, nowMs)}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenVitals}
              title="Inspect runtime quotas & vitals"
              className="inline-flex items-baseline gap-1.5 text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink)] cursor-pointer whitespace-nowrap"
            >
              <span className="font-hand text-[15.5px] leading-none">{activeRuntimeName}</span>
              {activeQuotaLabel && (
                <>
                  <span aria-hidden="true" className="text-[var(--border-ink)]">
                    ·
                  </span>
                  <span
                    className={
                      /\d/.test(activeQuotaLabel)
                        ? 'font-mono-tabular text-[11px] text-[var(--muted)]'
                        : 'font-hand text-[14.5px] leading-none text-[var(--muted)]'
                    }
                  >
                    {activeQuotaLabel}
                  </span>
                </>
              )}
            </button>
          )}

          {isAgentActive && (
            <span
              aria-hidden="true"
              data-testid="agent-pill-race-beacon"
              data-progress={raceProgressRatio.toFixed(2)}
              className="pointer-events-none absolute inset-x-1.5 bottom-0.5 h-[2.5px] overflow-hidden rounded-full bg-[var(--accent)]/15"
            >
              <span
                className="block h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                style={{
                  transform: `scaleX(${raceProgressRatio})`,
                  background: 'linear-gradient(90deg, var(--accent) 0%, var(--marigold) 100%)',
                }}
              />
              <span
                className="rat-race-beacon absolute inset-y-0 left-0 block w-[42%] rounded-full"
                style={{
                  background:
                    'linear-gradient(90deg, transparent 0%, rgba(255, 251, 240, 0.85) 50%, transparent 100%)',
                }}
              />
            </span>
          )}
        </div>

        <span aria-hidden="true" className="hidden h-3 w-px bg-[var(--border)] sm:inline-block" />

        {/* Backend-Driven Prepaid Quota Meter + 5-Signal Health Popover */}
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
            className="inline-flex items-center gap-2 rounded-lg px-2 py-1 transition-colors hover:bg-[var(--bg-elevated)] cursor-pointer whitespace-nowrap"
          >
            {loadingQuota && !prepaidQuota ? (
              <span className="font-hand text-[14.5px] leading-none text-[var(--muted)]">
                syncing…
              </span>
            ) : !prepaidQuota && quotaError ? (
              <span className="font-hand text-[14.5px] leading-none text-[var(--muted)]">
                {quotaError}
              </span>
            ) : (
              <>
                <span
                  data-testid="prepaid-quota-bar"
                  aria-hidden="true"
                  className="relative h-[5px] w-14 overflow-hidden rounded-full bg-[var(--border-ink)]/55"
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

                <span className="inline-flex items-baseline gap-1.5">
                  <span className={`font-hand text-[15.5px] leading-normal ${quotaToneClass}`}>
                    {quotaStatusWord}
                  </span>

                  <span
                    data-testid="prepaid-quota-readout"
                    className="hidden font-mono-tabular text-[11px] leading-normal text-[var(--ink-secondary)] sm:inline"
                  >
                    {formatTokenShort(prepaidQuota?.usedTokens ?? 0)}/
                    {formatTokenShort(prepaidQuota?.balanceTokens ?? 250_000)}
                  </span>
                </span>
              </>
            )}
          </button>

          {popoverOpen && (
            <div
              role="dialog"
              aria-label="Prepaid quota and health details"
              data-testid="prepaid-quota-popover"
              className="rat-paper-sheet rat-popover-in absolute left-1/2 top-full z-40 mt-2 w-[312px] -translate-x-1/2 space-y-2.5 rounded-xl p-3.5 font-sans text-[12px] text-[var(--ink)]"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-hand text-[18px] leading-none text-[var(--ink)]">
                  Prepaid Quota
                </span>
                <span className={`font-mono-tabular text-[11.5px] font-medium ${quotaToneClass}`}>
                  {prepaidQuota ? `${formatTokenShort(prepaidQuota.remainingTokens)} left` : 'offline'}
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                  <div
                    className="h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                    style={{
                      transform: `scaleX(${quotaRatio})`,
                      background: quotaBarFill,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono-tabular text-[11px] text-[var(--muted)]">
                  <span>{formatTokenShort(prepaidQuota?.usedTokens ?? 0)} used</span>
                  <span>
                    {usagePct}% of {(prepaidQuota?.balanceTokens ?? 250_000).toLocaleString()}
                  </span>
                </div>
              </div>

              {prepaidQuota && (
                <div className="space-y-1 border-t border-dashed border-[var(--border-ink)]/60 pt-2 text-[11px]">
                  <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                    <span className="font-hand text-[14.5px] leading-none">Chat stream</span>
                    <span className="font-mono-tabular">
                      {formatTokenShort(prepaidQuota.breakdown.chat)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                    <span className="font-hand text-[14.5px] leading-none">Agent runs</span>
                    <span className="font-mono-tabular">
                      {formatTokenShort(prepaidQuota.breakdown.agent)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                    <span className="font-hand text-[14.5px] leading-none">External tools</span>
                    <span className="font-mono-tabular">
                      {formatTokenShort(
                        prepaidQuota.breakdown.qa + prepaidQuota.breakdown.translate
                      )}
                    </span>
                  </div>
                </div>
              )}

              {coreHealth && (
                <div className="space-y-1 border-t border-dashed border-[var(--border-ink)]/60 pt-2 text-[11px]">
                  <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                    <span className="font-hand text-[14.5px] leading-none">Chat health</span>
                    <span
                      className={`font-mono-tabular font-medium ${
                        coreHealth.level === 'rot'
                          ? 'text-[var(--danger)]'
                          : coreHealth.level === 'drifting'
                            ? 'text-[var(--warn)]'
                            : 'text-[var(--ok)]'
                      }`}
                    >
                      {coreHealth.score}% · {coreHealth.syndrome}
                    </span>
                  </div>
                  {coreHealth.burn_per_turn > 0 && (
                    <div className="flex items-center justify-between text-[var(--muted)]">
                      <span className="font-hand text-[14px] leading-none">Burn / turn</span>
                      <span className="font-mono-tabular">
                        ~{formatTokenShort(coreHealth.burn_per_turn)}
                        {coreHealth.est_turns_left != null
                          ? ` · ~${coreHealth.est_turns_left}t left`
                          : ''}
                      </span>
                    </div>
                  )}
                  {dietSavings && dietSavings.total_saved_tokens > 0 && (
                    <div className="flex items-center justify-between text-[var(--ok)]">
                      <span className="font-hand text-[14px] leading-none">Token diet saved</span>
                      <span className="font-mono-tabular">
                        +{formatTokenShort(dietSavings.total_saved_tokens)}
                      </span>
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2 border-t border-dashed border-[var(--border-ink)]/60 pt-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-hand text-[14.5px] leading-none text-[var(--muted)]">
                    Balance cap
                  </span>
                  <div className="flex items-center gap-1">
                    {PRESET_BALANCES.map((preset) => {
                      const active = prepaidQuota?.balanceTokens === preset.value;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          disabled={loadingQuota}
                          onClick={() => void onMutatePrepaidQuota({ balanceTokens: preset.value })}
                          className={`rounded-md px-2 py-0.5 font-mono-tabular text-[10.5px] transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--accent)] font-medium text-[var(--accent-fg)]'
                              : 'bg-[var(--bg-elevated)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    data-testid="prepaid-topup-btn"
                    disabled={loadingQuota}
                    onClick={() => void onMutatePrepaidQuota({ topUpTokens: 100_000 })}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-ink)] bg-[var(--bg-elevated)] px-2 py-1 font-mono-tabular text-[11px] text-[var(--ink)] transition-colors hover:border-[var(--accent)] cursor-pointer disabled:opacity-45"
                  >
                    <Plus className="h-3 w-3 text-[var(--accent)]" />
                    <span>100k</span>
                  </button>

                  <button
                    type="button"
                    data-testid="prepaid-reset-btn"
                    disabled={loadingQuota || (prepaidQuota?.usedTokens ?? 0) === 0}
                    onClick={() => void onMutatePrepaidQuota({ resetUsage: true })}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-hand text-[14.5px] leading-none text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset cycle</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-dashed border-[var(--border-ink)]/60 pt-2 text-[11px] text-[var(--muted)]">
                <span
                  title={prepaidQuota?.model ?? 'gemini-4-hydrogen'}
                  className="font-mono-tabular whitespace-nowrap"
                >
                  {contextHealth.turnCount}{' '}
                  {contextHealth.turnCount === 1 ? 'turn' : 'turns'}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setPopoverOpen(false);
                      onNewConversation();
                    }}
                    className="rounded px-1.5 py-0.5 font-hand text-[14.5px] leading-none text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    new
                  </button>
                  {onRunTrim && (
                    <button
                      type="button"
                      disabled={runningTrim}
                      onClick={() => {
                        setPopoverOpen(false);
                        onRunTrim();
                      }}
                      title="Drop hidden tool sludge in-place (0 quota)"
                      className="rounded px-1.5 py-0.5 font-mono-tabular text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] disabled:opacity-45 cursor-pointer"
                    >
                      /trim
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={runningHandoff}
                    onClick={() => {
                      setPopoverOpen(false);
                      onRunHandoff();
                    }}
                    title="Compress active session context (0 cloud quota)"
                    className="rounded px-1.5 py-0.5 font-mono-tabular font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)] cursor-pointer"
                  >
                    /handoff
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {hasCompletedRace && lastRun?.winner && (
          <button
            type="button"
            data-testid="status-last-race"
            onClick={onOpenAgentRun}
            className="hidden items-center gap-1.5 rounded-full border border-[var(--border-ink)] bg-[var(--bg-elevated)] px-2.5 py-0.5 font-hand text-[14.5px] leading-none text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer lg:inline-flex whitespace-nowrap"
          >
            <span>
              race {lastRun.winner.agent} ({lastRun.winner.verdict})
            </span>
          </button>
        )}
      </div>

      {/* Zone 3 (Right): ⌘K · Vitals/Runs · Refresh · Sun/Moon · Fold */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="header-palette-trigger"
          onClick={onOpenPalette}
          title="Command palette (⌘K)"
          className="hidden h-7 items-center gap-1.5 rounded-full border border-[var(--border-ink)] bg-[var(--sticker)] px-2.5 text-[var(--ink-secondary)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer sm:inline-flex whitespace-nowrap"
        >
          <Search className="h-3 w-3" />
          <span className="font-mono-tabular text-[10.5px]">⌘K</span>
        </button>

        <button
          type="button"
          data-testid="header-vitals-btn"
          onClick={onOpenVitals}
          aria-label="Open Vitals, Run History and Evolve drawer"
          title="Vitals, runs & diffs"
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
        >
          <Activity className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          data-testid="status-refresh-btn"
          disabled={refreshing}
          onClick={onRefresh}
          aria-label="Refresh status, quota, and vitals"
          title="Refresh status & quota"
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] disabled:opacity-45 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        </button>

        <SunMoonToggle theme={theme} onChange={onSetTheme} compact />

        <button
          type="button"
          data-testid="dock-fold-toggle"
          onClick={onFoldToCompanion}
          aria-label="Fold to Companion Card"
          title="Fold back to centered Companion Card"
          className="rat-sticker-btn h-7 px-3"
        >
          <Minimize2 className="h-3 w-3 text-[var(--accent)]" />
          <span className="hidden font-hand text-[15px] leading-none md:inline">Fold</span>
        </button>
      </div>
    </header>
  );
}
