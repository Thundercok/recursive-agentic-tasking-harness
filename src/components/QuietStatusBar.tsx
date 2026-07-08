import { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Keyboard,
  Maximize2,
  Minimize2,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Terminal,
} from 'lucide-react';
import type { DeskPostureMode } from '../engine/deskPosture';
import { SunMoonToggle } from './SunMoonToggle';
import { PrepaidQuotaPopover } from './PrepaidQuotaPopover';
import { TokenSavingsPopover } from './TokenSavingsPopover';
import type { ContextHealthSnapshot } from '../engine/contextHealth';
import {
  formatQuotaCompact,
  resolveActiveRuntime,
  type PrepaidQuotaSnapshot,
  type AgentPCoreDietSavings,
  type AgentPCoreLaneSelection,
  type AgentPCoreRunResponse,
  type AgentPCoreStatus,
} from '../engine/agentPCoreBridge';
import {
  computeRaceProgressRatio,
  formatElapsedSeconds,
  getCorePhaseShort,
  getLaneAccent,
  type ActiveCoreTask,
} from '../engine/raceProgress';

interface QuietStatusBarProps {
  projectName: string;
  postureMode: DeskPostureMode;
  onChangePosture: (mode: DeskPostureMode) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  status: AgentPCoreStatus | null;
  pinnedLane: AgentPCoreLaneSelection;
  prepaidQuota: PrepaidQuotaSnapshot | null;
  loadingQuota: boolean;
  quotaError: string | null;
  onMutatePrepaidQuota: (payload: {
    balanceTokens?: number;
    topUpTokens?: number;
    resetUsage?: boolean;
  }) => Promise<void>;
  dietLedger?: AgentPCoreDietSavings | null;
  loadingDiet?: boolean;
  bypassNextTurn?: boolean;
  onToggleBypassNextTurn?: () => void;
  onToggleDietPaused?: (paused: boolean) => Promise<void>;
  onResetDietStats?: () => Promise<void>;
  contextHealth: ContextHealthSnapshot;
  activeTask: ActiveCoreTask | null;
  lastRun: AgentPCoreRunResponse | null;
  runningHandoff: boolean;
  runningTrim?: boolean;
  refreshing: boolean;
  theme: 'light' | 'dark';
  onSetTheme: (next: 'light' | 'dark') => void;
  onOpenPalette: () => void;
  onOpenShortcuts: () => void;
  onOpenVitals: () => void;
  onOpenDebugTerminal?: () => void;
  onOpenAgentRun: () => void;
  onRunHandoff: () => void;
  onRunTrim?: () => void;
  onRefresh: () => void;
  onNewConversation: () => void;
}

export function QuietStatusBar({
  projectName,
  postureMode,
  onChangePosture,
  sidebarOpen,
  onToggleSidebar,
  status,
  pinnedLane,
  prepaidQuota,
  loadingQuota,
  quotaError,
  onMutatePrepaidQuota,
  dietLedger = null,
  loadingDiet = false,
  bypassNextTurn = false,
  onToggleBypassNextTurn,
  onToggleDietPaused,
  onResetDietStats,
  contextHealth,
  activeTask,
  lastRun,
  runningHandoff,
  runningTrim = false,
  refreshing,
  theme,
  onSetTheme,
  onOpenPalette,
  onOpenShortcuts,
  onOpenVitals,
  onOpenDebugTerminal,
  onOpenAgentRun,
  onRunHandoff,
  onRunTrim,
  onRefresh,
  onNewConversation,
}: QuietStatusBarProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!activeTask) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [activeTask]);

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

  return (
    <header
      data-testid="quiet-status-bar"
      className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-dashed border-[var(--border-ink)]/65 bg-[var(--bg-surface)] px-3 text-[12px] sm:gap-4 sm:px-4"
    >
      {/* Zone 1 (Left): Sidebar toggle (workbench) + Hand-labeled Breadcrumb */}
      <div className="flex min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap sm:gap-2">
        {postureMode === 'workbench' && !sidebarOpen && (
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

        {(postureMode === 'sheet' || !sidebarOpen) && (
          <>
            <span className="shrink-0 whitespace-nowrap font-hand text-[20px] leading-none text-[var(--ink)] sm:text-[21px]">
              Agent-P desk
            </span>
            <span aria-hidden="true" className="hidden text-[var(--border-ink)] sm:inline">
              /
            </span>
          </>
        )}
        <span
          className={`max-w-[140px] truncate font-hand text-[17.5px] leading-none sm:max-w-[200px] ${
            postureMode === 'sheet' || !sidebarOpen ? 'hidden sm:inline' : 'inline'
          } ${
            postureMode === 'workbench' && sidebarOpen
              ? 'text-[var(--ink)]'
              : 'text-[var(--ink-secondary)]'
          }`}
        >
          {projectName}
        </span>
      </div>

      {/* Zone 2 (Center): Unified Runtime/Race Indicator + Backend Prepaid Quota Meter */}
      <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
        <div
          data-testid="status-agent-pill"
          data-racing={isRaceActive ? 'true' : 'false'}
          data-active={isAgentActive ? 'true' : 'false'}
          className={`relative items-center gap-1.5 rounded-lg px-2 py-1 transition-colors ${
            isAgentActive
              ? 'inline-flex border border-[var(--accent)]/40 bg-[var(--accent-subtle)]/70 pb-1.5'
              : 'hidden hover:bg-[var(--bg-elevated)] sm:inline-flex'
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
                    <span className="font-mono-tabular text-[11.5px]">
                      {activeTask.lanes.length}
                    </span>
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
                          isPulsing ? 'agent-p-lane-dot-pulse' : ''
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
                className="agent-p-race-beacon absolute inset-y-0 left-0 block w-[42%] rounded-full"
                style={{
                  background:
                    'linear-gradient(90deg, transparent 0%, rgba(255, 251, 240, 0.85) 50%, transparent 100%)',
                }}
              />
            </span>
          )}
        </div>

        <span aria-hidden="true" className="hidden h-3 w-px bg-[var(--border)] md:inline-block" />

        <div className="hidden md:inline-flex">
          <PrepaidQuotaPopover
            prepaidQuota={prepaidQuota}
            loadingQuota={loadingQuota}
            quotaError={quotaError}
            onMutatePrepaidQuota={onMutatePrepaidQuota}
            coreHealth={status?.chat_health ?? null}
            dietSavings={dietLedger ?? status?.diet_savings ?? null}
            contextHealth={contextHealth}
            runningHandoff={runningHandoff}
            runningTrim={runningTrim}
            onRunHandoff={onRunHandoff}
            onRunTrim={onRunTrim}
            onNewConversation={onNewConversation}
          />
        </div>

        {onToggleBypassNextTurn && onToggleDietPaused && onResetDietStats && (
          <>
            <span aria-hidden="true" className="hidden h-3 w-px bg-[var(--border)] md:inline-block" />
            <div className="hidden md:inline-flex">
              <TokenSavingsPopover
                dietLedger={dietLedger ?? status?.diet_savings ?? null}
                usedTokens={prepaidQuota?.usedTokens}
                bypassNextTurn={bypassNextTurn}
                loadingDiet={loadingDiet}
                onToggleBypassNextTurn={onToggleBypassNextTurn}
                onToggleDietPaused={onToggleDietPaused}
                onResetDietStats={onResetDietStats}
              />
            </div>
          </>
        )}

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
          data-testid="header-shortcuts-btn"
          onClick={onOpenShortcuts}
          aria-label="Keyboard shortcuts (⌘/)"
          title="Keyboard shortcuts (⌘/)"
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
        >
          <Keyboard className="h-3.5 w-3.5" />
        </button>

        {onOpenDebugTerminal && (
          <button
            type="button"
            data-testid="header-debug-terminal-btn"
            onClick={onOpenDebugTerminal}
            aria-label="Open Dev Debug Terminal"
            title="Dev Debug Terminal (⌃` · dev only)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--accent)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
          >
            <Terminal className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          data-testid="status-refresh-btn"
          disabled={refreshing}
          onClick={onRefresh}
          aria-label="Refresh status, quota, and vitals"
          title="Refresh status & quota"
          className="hidden h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] disabled:opacity-45 cursor-pointer sm:inline-flex"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        </button>

        <SunMoonToggle theme={theme} onChange={onSetTheme} compact />

        {/* 3-tier posture continuum: Ask (companion) · Sheet (floating) · Full (workbench) */}
        <div
          role="group"
          aria-label="Desk layout mode"
          data-testid="posture-switcher"
          className="inline-flex items-center rounded-full border border-[var(--border-ink)] bg-[var(--bg-elevated)] p-0.5"
        >
          <button
            type="button"
            data-testid="posture-companion-btn"
            aria-label="Switch to Ask-only Companion Card"
            aria-pressed={postureMode === 'companion'}
            title="Ask-only Companion Card"
            onClick={() => onChangePosture('companion')}
            className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-[var(--ink-secondary)] transition-colors cursor-pointer whitespace-nowrap ${
              postureMode === 'companion'
                ? 'bg-[var(--sticker)] text-[var(--ink)] shadow-xs'
                : 'hover:text-[var(--ink)]'
            }`}
          >
            <Minimize2 className="h-2.5 w-2.5 text-[var(--accent)]" />
            <span className="hidden font-hand text-[14px] leading-none md:inline">Ask</span>
          </button>

          <button
            type="button"
            data-testid="posture-sheet-btn"
            aria-label="Switch to Floating Desk Sheet"
            aria-pressed={postureMode === 'sheet'}
            title="Focused Floating Desk Sheet"
            onClick={() => onChangePosture('sheet')}
            className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-[var(--ink-secondary)] transition-colors cursor-pointer whitespace-nowrap ${
              postureMode === 'sheet'
                ? 'bg-[var(--sticker)] text-[var(--ink)] shadow-xs'
                : 'hover:text-[var(--ink)]'
            }`}
          >
            <BookOpen className="h-2.5 w-2.5 text-[var(--accent)]" />
            <span className="hidden font-hand text-[14px] leading-none md:inline">Sheet</span>
          </button>

          <button
            type="button"
            data-testid="posture-workbench-btn"
            aria-label="Switch to Full-Screen Workbench"
            aria-pressed={postureMode === 'workbench'}
            title="Full-Screen Workbench with sidebar"
            onClick={() => onChangePosture('workbench')}
            className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-[var(--ink-secondary)] transition-colors cursor-pointer whitespace-nowrap ${
              postureMode === 'workbench'
                ? 'bg-[var(--sticker)] text-[var(--ink)] shadow-xs'
                : 'hover:text-[var(--ink)]'
            }`}
          >
            <Maximize2 className="h-2.5 w-2.5 text-[var(--accent)]" />
            <span className="hidden font-hand text-[14px] leading-none md:inline">Full</span>
          </button>
        </div>
      </div>
    </header>
  );
}
