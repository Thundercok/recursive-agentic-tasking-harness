import { useEffect, useState } from 'react';
import {
  BookOpen,
  FlaskConical,
  Maximize2,
  Minimize2,
  PanelLeftOpen,
  Search,
  Terminal,
} from 'lucide-react';
import type { DeskPostureMode } from '../engine/deskPosture';
import { HardwareLed } from './HardwareOrnaments';
import { SunMoonToggle } from './SunMoonToggle';
import { PrepaidQuotaPopover } from './PrepaidQuotaPopover';
import type { ContextHealthSnapshot } from '../engine/contextHealth';
import {
  formatQuotaCompact,
  resolveActiveRuntime,
  type PrepaidQuotaSnapshot,
  type RatCoreDietSavings,
  type RatCoreLaneSelection,
  type RatCoreRunResponse,
  type RatCoreStatus,
} from '../engine/ratCoreBridge';
import {
  computeRaceProgressRatio,
  formatElapsedSeconds,
  getCorePhaseShort,
  type ActiveCoreTask,
} from '../engine/raceProgress';
import { formatShortcutLabel, onApplePlatform } from '../engine/keyboardShortcuts';
const keyLabel = (s: string) => formatShortcutLabel(s, onApplePlatform());

interface QuietStatusBarProps {
  projectName: string;
  postureMode: DeskPostureMode;
  onChangePosture: (mode: DeskPostureMode) => void;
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
  dietLedger?: RatCoreDietSavings | null;
  loadingDiet?: boolean;
  bypassNextTurn?: boolean;
  onToggleBypassNextTurn?: () => void;
  onToggleDietPaused?: (paused: boolean) => Promise<void>;
  onResetDietStats?: () => Promise<void>;
  contextHealth: ContextHealthSnapshot;
  activeTask: ActiveCoreTask | null;
  lastRun: RatCoreRunResponse | null;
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
  stubMode?: boolean;
  onToggleStubMode?: () => void;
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
  contextHealth,
  activeTask,
  runningHandoff,
  runningTrim = false,
  theme,
  onSetTheme,
  onOpenPalette,
  onOpenVitals,
  onOpenDebugTerminal,
  onOpenAgentRun,
  onRunHandoff,
  onRunTrim,
  onNewConversation,
  stubMode = false,
  onToggleStubMode,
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

  return (
    <header
      data-testid="quiet-status-bar"
      className="owca-brushed-bar flex h-12 shrink-0 items-center justify-between gap-3 px-3 text-[12px] sm:gap-4 sm:px-4"
    >
      {/* Zone 1 (Left): Sidebar toggle + Brand Mark & Project */}
      <div className="flex min-w-0 shrink-0 items-center gap-2 whitespace-nowrap">
        {postureMode === 'workbench' && !sidebarOpen && (
          <button
            type="button"
            data-testid="sidebar-expand-btn"
            onClick={onToggleSidebar}
            aria-label="Open sidebar"
            title={keyLabel('Open sidebar (⌘B)')}
            className="rat-sticker-btn h-7 w-7 shrink-0 p-0"
          >
            <PanelLeftOpen className="h-3.5 w-3.5" />
          </button>
        )}

        <span className="max-w-[180px] truncate font-display text-[13.5px] font-bold text-[#faf8f0] sm:max-w-[240px]">
          {projectName}
        </span>
      </div>

      {/* Zone 2 (Center): Single Clean Runtime / Race Readout + Unified Quota Popover */}
      <div className="flex min-w-0 items-center gap-2">
        <div
          data-testid="status-agent-pill"
          data-racing={isRaceActive ? 'true' : 'false'}
          data-active={isAgentActive ? 'true' : 'false'}
          className={`owca-recessed-slot relative items-center gap-1.5 px-2.5 py-1 transition-colors ${
            isAgentActive
              ? 'inline-flex border-[#ff9d3b]/75 pb-2'
              : 'hidden sm:inline-flex'
          }`}
        >
          {isAgentActive && activeTask ? (
            <button
              type="button"
              data-testid="status-race-pulse"
              onClick={onOpenAgentRun}
              title={activeTask.phaseDetail || `${phaseLabel} — click to inspect`}
              className="inline-flex items-center gap-1.5 text-[#e8fffc] cursor-pointer whitespace-nowrap"
            >
              <HardwareLed tone={isRaceActive ? 'amber' : 'teal'} size="xs" pulse />
              <span className="text-[12px] font-bold text-[#ffb156]">
                {isRaceActive ? `Race ${activeTask.lanes.length}` : activeTask.lanes[0] || 'run'}
              </span>
              <span aria-hidden="true" className="text-[#72b8b5]">
                ·
              </span>
              <span className="max-w-[130px] truncate text-[11.5px] text-[#c7f5f0]">
                {activeTask.phaseDetail || phaseLabel}
              </span>
              <span className="shrink-0 font-mono-tabular text-[11px] text-[#8fd4cf]">
                {formatElapsedSeconds(activeTask.startedAt, nowMs)}
              </span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="header-vitals-btn"
              onClick={onOpenVitals}
              title="Open Activity, Quotas & Run History"
              className="inline-flex items-center gap-1.5 text-[#e6fffc] transition-colors hover:text-white cursor-pointer whitespace-nowrap"
            >
              <HardwareLed tone={activeQuotaLabel === 'offline' ? 'amber' : 'teal'} size="xs" />
              <span className="text-[12px] font-semibold">{activeRuntimeName}</span>
              {activeQuotaLabel && (
                <>
                  <span aria-hidden="true" className="text-[#6cb3b0]">
                    ·
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[#9de5df]">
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
              className="owca-led-track pointer-events-none absolute inset-x-1.5 bottom-0.5 h-[4px]"
            >
              <span
                className="owca-led-fill owca-led-fill--amber block h-full w-full origin-left transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                style={{ transform: `scaleX(${raceProgressRatio})` }}
              />
            </span>
          )}
        </div>

        <div className="hidden lg:inline-flex">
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
      </div>

      {/* Zone 3 (Right): Essential Actions Only — Command Palette · Terminal · Theme · Layout */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="header-palette-trigger"
          onClick={onOpenPalette}
          title={keyLabel('Command palette & shortcuts (⌘K)')}
          className="rat-sticker-btn hidden h-7 gap-1.5 px-2.5 sm:inline-flex whitespace-nowrap"
        >
          <Search className="h-3 w-3 text-[var(--accent)]" />
          <span className="font-mono-tabular text-[11px]">{keyLabel('⌘K')}</span>
        </button>

        {onToggleStubMode && (
          <button
            type="button"
            data-testid="header-stub-mode-btn"
            aria-pressed={stubMode}
            onClick={onToggleStubMode}
            title={
              stubMode
                ? 'Stubs Mode ON (0 paid API) — click to switch back to Live'
                : 'Enable Stubs Mode (test locally without any paid API)'
            }
            className={`h-7 gap-1.5 px-2 text-[11.5px] whitespace-nowrap ${
              stubMode
                ? 'rat-hand-btn owca-btn-amber'
                : 'rat-sticker-btn'
            }`}
          >
            <FlaskConical className={`h-3.5 w-3.5 ${stubMode ? '' : 'text-[var(--accent)]'}`} />
            <span className="hidden sm:inline">{stubMode ? 'Stubs On' : 'Stubs'}</span>
          </button>
        )}

        {onOpenDebugTerminal && (
          <button
            type="button"
            data-testid="header-debug-terminal-btn"
            onClick={onOpenDebugTerminal}
            aria-label="Open Terminal"
            title="Terminal (⌃`)"
            className="rat-sticker-btn h-7 gap-1.5 px-2 text-[11.5px] whitespace-nowrap"
          >
            <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="hidden xl:inline">Terminal</span>
          </button>
        )}

        <SunMoonToggle theme={theme} onChange={onSetTheme} compact />

        <div
          role="group"
          aria-label="Workspace layout mode"
          data-testid="posture-switcher"
          className="owca-rocker-track inline-flex items-center"
        >
          <button
            type="button"
            data-testid="posture-companion-btn"
            aria-label="Switch to Ask-only Companion Card"
            aria-pressed={postureMode === 'companion'}
            title="Ask Card"
            onClick={() => onChangePosture('companion')}
            className={`inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11.5px] font-bold transition-all cursor-pointer whitespace-nowrap ${
              postureMode === 'companion' ? 'owca-rocker-thumb' : 'hover:text-white'
            }`}
          >
            <Minimize2 className="h-2.5 w-2.5" />
            <span className="hidden md:inline">Ask</span>
          </button>

          <button
            type="button"
            data-testid="posture-sheet-btn"
            aria-label="Switch to Floating Sheet"
            aria-pressed={postureMode === 'sheet'}
            title="Focused Sheet"
            onClick={() => onChangePosture('sheet')}
            className={`inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11.5px] font-bold transition-all cursor-pointer whitespace-nowrap ${
              postureMode === 'sheet' ? 'owca-rocker-thumb' : 'hover:text-white'
            }`}
          >
            <BookOpen className="h-2.5 w-2.5" />
            <span className="hidden md:inline">Sheet</span>
          </button>

          <button
            type="button"
            data-testid="posture-workbench-btn"
            aria-label="Switch to Full-Screen Workbench"
            aria-pressed={postureMode === 'workbench'}
            title="Full Workbench"
            onClick={() => onChangePosture('workbench')}
            className={`inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11.5px] font-bold transition-all cursor-pointer whitespace-nowrap ${
              postureMode === 'workbench' ? 'owca-rocker-thumb' : 'hover:text-white'
            }`}
          >
            <Maximize2 className="h-2.5 w-2.5" />
            <span className="hidden md:inline">Full</span>
          </button>
        </div>
      </div>
    </header>
  );
}
