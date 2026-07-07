import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Loader2,
  Plus,
  RefreshCw,
  Scissors,
} from 'lucide-react';
import {
  RAT_CORE_LANES,
  formatQuotaCompact,
  formatTokensCompact,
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

export function QuietStatusBar({
  pinnedLane,
  onChangeLane,
  status,
  contextHealth,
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

  const combinedPressure = Math.max(
    contextHealth.usagePct,
    Math.round(contextHealth.historyDepthPct * 0.65)
  );
  const filledSteps =
    contextHealth.messageCount === 0 && contextHealth.estimatedTokens === 0
      ? 0
      : combinedPressure >= 70
        ? 3
        : combinedPressure >= 30
          ? 2
          : 1;

  const toneClass =
    contextHealth.level === 'heavy'
      ? 'text-[var(--danger)]'
      : contextHealth.level === 'warming'
        ? 'text-[var(--warn)]'
        : 'text-[var(--ok)]';

  const activeAccentColor =
    contextHealth.level === 'heavy'
      ? 'var(--danger)'
      : contextHealth.level === 'warming'
        ? 'var(--marigold)'
        : 'var(--accent)';

  const isAgentRacing = Boolean(activeTask?.isRace);
  const agentRacePhaseLabel = activeTask ? getCorePhaseShort(activeTask.phase) : null;

  const hasCompletedRace =
    !activeTask &&
    Boolean(lastRun?.ok && lastRun.candidates && lastRun.candidates.length > 1 && lastRun.winner);

  return (
    <div
      data-testid="quiet-status-bar"
      className="relative flex shrink-0 flex-wrap items-center justify-between gap-x-2.5 gap-y-2 border-b border-[var(--hairline)] px-4 py-2 font-mono-tabular text-[11px] text-[var(--ink-secondary)] sm:px-5"
    >
      {/* Left: quiet oat trace chips (lane · runtime -> Context Health -> live race pulse) */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <div
          data-testid="status-agent-pill"
          data-racing={isAgentRacing ? 'true' : 'false'}
          className={`rat-soft-chip relative inline-flex items-center gap-1.5 overflow-hidden px-2.5 py-0.5 transition-colors ${
            isAgentRacing
              ? 'border-[var(--accent)]/65 bg-[var(--accent-subtle)]/65 text-[var(--ink)]'
              : ''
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

          <label className="relative inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--ink)] hover:text-[var(--accent)]">
            <span className="sr-only">Agent routing lane</span>
            <span>{pinnedLane}</span>
            <ChevronDown className="h-3 w-3 opacity-65" aria-hidden="true" />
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

          <span aria-hidden="true" className="opacity-35">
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
            className={`transition-colors hover:text-[var(--ink)] cursor-pointer ${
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

        <span aria-hidden="true" className="hidden text-[var(--muted)] opacity-55 sm:inline">
          →
        </span>

        {/* Calm Stepped-Stairs Context Health Chip + Popover */}
        <div ref={popoverRef} className="relative">
          <button
            type="button"
            data-testid="context-health-indicator"
            aria-expanded={popoverOpen}
            aria-label={`Context health: ${contextHealth.label}, ${contextHealth.compactTokens} of ${contextHealth.compactLimit} tokens, ${contextHealth.activeWindowMessages} of ${contextHealth.historyWindowMax} history messages`}
            onClick={() => setPopoverOpen((v) => !v)}
            className="rat-soft-chip inline-flex items-center gap-1.5 px-2.5 py-0.5 transition-colors hover:border-[var(--border-ink)] hover:bg-[var(--sticker)] cursor-pointer"
          >
            <SteppedHealthStairs
              filledSteps={filledSteps}
              activeColor={activeAccentColor}
            />

            <span className={`font-hand text-[14px] leading-none font-medium ${toneClass}`}>
              {contextHealth.label}
            </span>
            <span className="text-[var(--ink)]">
              {contextHealth.compactTokens}/{contextHealth.compactLimit}
            </span>
            {!activeTask && (
              <span className="hidden text-[var(--muted)] sm:inline">
                · {contextHealth.activeWindowMessages}/{contextHealth.historyWindowMax} depth
              </span>
            )}
          </button>

          {/* Clean Warm-Paper Context Health Instrument Popover */}
          {popoverOpen && (
            <div
              role="dialog"
              aria-label="Context health details"
              data-testid="context-health-popover"
              className="rat-paper-sheet workspace-fade-in absolute left-0 top-full z-30 mt-2 w-[320px] space-y-3 rounded-[20px] p-4 font-sans text-[12px] text-[var(--ink)]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-hand text-[19px] text-[var(--ink)]">
                  Context Health
                </span>
                <span
                  className={`rat-soft-chip px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium ${toneClass}`}
                >
                  {contextHealth.label} · {contextHealth.remainingPct}% free
                </span>
              </div>

              {/* Dual Hand-Drawn Gauges: Token Budget Arc + Session History Depth Cup */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col items-center rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-2.5 text-center">
                  <span className="font-hand text-[14.5px] text-[var(--ink)]">
                    tokens{' '}
                    <span className="font-mono-tabular text-[11px] text-[var(--accent)]">
                      {contextHealth.usagePct}%
                    </span>
                  </span>
                  <TokenArcGauge
                    pct={contextHealth.usagePct}
                    accentColor={activeAccentColor}
                  />
                  <span className="font-mono-tabular text-[10.5px] text-[var(--ink-secondary)]">
                    ~{contextHealth.compactTokens} / {contextHealth.compactLimit}
                  </span>
                </div>

                <div className="flex flex-col items-center rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-2.5 text-center">
                  <span className="font-hand text-[14.5px] text-[var(--ink)]">
                    depth{' '}
                    <span className="font-mono-tabular text-[11px] text-[var(--accent)]">
                      {contextHealth.activeWindowMessages}/{contextHealth.historyWindowMax}
                    </span>
                  </span>
                  <HistoryCupGauge
                    pct={contextHealth.historyDepthPct}
                    overflow={contextHealth.trimmedMessages > 0}
                  />
                  <span className="font-mono-tabular text-[10.5px] text-[var(--ink-secondary)]">
                    {contextHealth.turnCount} {contextHealth.turnCount === 1 ? 'turn' : 'turns'}
                  </span>
                </div>
              </div>

              {contextHealth.trimmedMessages > 0 && (
                <p className="rounded-xl border border-[var(--warn)]/35 bg-[var(--warn-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--warn)]">
                  {contextHealth.trimmedMessages} older message
                  {contextHealth.trimmedMessages === 1 ? '' : 's'} outside the active 10-message chat window.
                </p>
              )}

              {contextHealth.hostSession && (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)]">
                  host ({contextHealth.hostSession.source}): {contextHealth.hostSession.remaining_pct}% free ·{' '}
                  {formatTokensCompact(contextHealth.hostSession.context_tokens)}/
                  {formatTokensCompact(contextHealth.hostSession.context_limit)}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setPopoverOpen(false);
                    onNewConversation();
                  }}
                  className="rat-hand-btn px-3 py-1 font-hand text-[14.5px]"
                >
                  <Plus className="h-3 w-3" />
                  <span>fresh thread</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPopoverOpen(false);
                    onRunHandoff();
                  }}
                  className="rat-hand-btn rat-hand-btn-soft px-3 py-1 font-mono-tabular text-[11px] font-medium"
                >
                  <Scissors className="h-3 w-3 text-[var(--accent)]" />
                  <span>/handoff</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Vivid Real-Time Race & Verification Progress Pulse inside the Status Bar */}
        {activeTask && (
          <button
            type="button"
            data-testid="status-race-pulse"
            onClick={onOpenAgentRun}
            title="Inspect live verification & race progress in Agent Workbench"
            className="inline-flex items-center gap-1.5 rounded-full border-[1.4px] border-[var(--line)] bg-[var(--accent-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink)] shadow-[0_1.5px_0_rgba(58,49,39,0.1)] transition-transform hover:-translate-y-0.5 cursor-pointer"
          >
            {/* Concentric pulsing verification beacon */}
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

            {/* Animated wavy verification progress pulse */}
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
            className="rat-soft-chip inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-ink)] hover:text-[var(--ink)] cursor-pointer"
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
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          data-testid="status-handoff-btn"
          disabled={runningHandoff}
          onClick={onRunHandoff}
          title="Compress active session context (0 cloud quota)"
          className="rat-soft-chip inline-flex items-center gap-1 px-2.5 py-0.5 text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-ink)] hover:text-[var(--ink)] disabled:opacity-45 cursor-pointer"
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
          aria-label="Refresh status and vitals"
          title="Refresh runtimes & vitals"
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] disabled:opacity-45 cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>
    </div>
  );
}

/**
 * Clean hand-inked 3-step stairs meter in Warm Linen & Botanical Sage
 */
function SteppedHealthStairs({
  filledSteps,
  activeColor,
}: {
  filledSteps: number;
  activeColor: string;
}) {
  const step1Fill = filledSteps >= 1 ? 'var(--accent-subtle)' : 'var(--sticker)';
  const step2Fill = filledSteps >= 2 ? 'var(--butter)' : 'var(--sticker)';
  const step3Fill = filledSteps >= 3 ? activeColor : 'var(--sticker)';
  const dotX = filledSteps <= 1 ? 5.5 : filledSteps === 2 ? 13.5 : 21.5;

  return (
    <svg
      width="26"
      height="16"
      viewBox="0 0 26 16"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle
        cx={dotX}
        cy="3"
        r="2"
        fill={filledSteps === 0 ? 'var(--accent)' : activeColor}
        stroke="var(--line)"
        strokeWidth="1.2"
      />
      <rect
        x="1.5"
        y="10.5"
        width="7"
        height="4"
        rx="1"
        fill={step1Fill}
        stroke="var(--line)"
        strokeWidth="1.25"
      />
      <rect
        x="9.5"
        y="8.2"
        width="7"
        height="6.3"
        rx="1"
        fill={step2Fill}
        stroke="var(--line)"
        strokeWidth="1.25"
      />
      <rect
        x="17.5"
        y="5.8"
        width="7"
        height="8.7"
        rx="1"
        fill={step3Fill}
        stroke="var(--line)"
        strokeWidth="1.25"
      />
    </svg>
  );
}

/**
 * Hand-drawn dotted-to-solid Arc Gauge for Token Budget
 */
function TokenArcGauge({ pct, accentColor }: { pct: number; accentColor: string }) {
  const clamped = Math.max(0, Math.min(100, pct));
  const r = 40;
  const cx = 50;
  const cy = 50;
  const startDeg = 152;
  const endDeg = 28;
  const sweep = startDeg - endDeg;
  const currentDeg = startDeg - (clamped / 100) * sweep;

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const pt = (deg: number) => ({
    x: cx + r * Math.cos(toRad(deg)),
    y: cy - r * Math.sin(toRad(deg)),
  });

  const pStart = pt(startDeg);
  const pEnd = pt(endDeg);
  const pNow = pt(Math.max(endDeg, Math.min(startDeg - 5, currentDeg)));

  return (
    <svg width="100" height="42" viewBox="0 0 100 44" fill="none" aria-hidden="true" className="my-1">
      <path
        d={`M ${pStart.x.toFixed(1)} ${pStart.y.toFixed(1)} A ${r} ${r} 0 0 1 ${pEnd.x.toFixed(1)} ${pEnd.y.toFixed(1)}`}
        stroke="var(--border-ink)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray="1.5 6"
      />
      {clamped > 0 && (
        <path
          d={`M ${pStart.x.toFixed(1)} ${pStart.y.toFixed(1)} A ${r} ${r} 0 0 1 ${pNow.x.toFixed(1)} ${pNow.y.toFixed(1)}`}
          stroke={accentColor}
          strokeWidth="3.8"
          strokeLinecap="round"
        />
      )}
      <circle
        cx={clamped === 0 ? pStart.x : pNow.x}
        cy={clamped === 0 ? pStart.y : pNow.y}
        r="4.2"
        fill={accentColor}
        stroke="var(--line)"
        strokeWidth="1.45"
      />
    </svg>
  );
}

/**
 * Hand-drawn botanical ink glass cup filling with session history depth
 */
function HistoryCupGauge({ pct, overflow }: { pct: number; overflow: boolean }) {
  const clamped = Math.max(0, Math.min(100, pct));
  const liquidHeight = clamped === 0 ? 4 : Math.round((clamped / 100) * 26) + 3;
  const liquidTop = 38 - liquidHeight;
  const liquidFill = overflow ? 'var(--marigold)' : 'var(--accent)';

  return (
    <svg width="50" height="42" viewBox="0 0 52 44" fill="none" aria-hidden="true" className="my-1">
      <defs>
        <clipPath id="rat-history-cup-clip">
          <path d="M13 8 L16 37 Q26 40 36 37 L39 8 Z" />
        </clipPath>
      </defs>
      <path d="M13 8 L16 37 Q26 40 36 37 L39 8 Z" fill="var(--bg-elevated)" fillOpacity="0.65" />
      <g clipPath="url(#rat-history-cup-clip)">
        <path
          d={`M8 ${liquidTop} Q16 ${liquidTop - 2.6} 24 ${liquidTop} T40 ${liquidTop} T52 ${liquidTop} L52 42 L8 42 Z`}
          fill={liquidFill}
          fillOpacity={clamped === 0 ? 0.35 : 0.75}
          className="cup-liquid-wave"
        />
        {clamped > 15 && (
          <>
            <circle cx="21" cy={Math.min(34, liquidTop + 7)} r="1.4" fill="var(--sticker)" fillOpacity="0.7" />
            <circle cx="30" cy={Math.min(35, liquidTop + 11)} r="1.1" fill="var(--sticker)" fillOpacity="0.65" />
          </>
        )}
      </g>
      <path
        d="M13 8 L16 37 Q26 40 36 37 L39 8"
        stroke="var(--line)"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14.5 11.5 L16.2 26"
        stroke="var(--sticker)"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.75"
      />
    </svg>
  );
}
