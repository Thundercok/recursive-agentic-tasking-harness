import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Pause, Play, RotateCcw } from 'lucide-react';
import type { AgentPCoreDietSavings } from '../engine/agentPCoreBridge';
import { computeDietSummary, type DietStrategyId } from '../engine/tokenDiet';

interface TokenSavingsPopoverProps {
  dietLedger: AgentPCoreDietSavings | null;
  usedTokens?: number;
  bypassNextTurn: boolean;
  loadingDiet: boolean;
  onToggleBypassNextTurn: () => void;
  onToggleDietPaused: (paused: boolean) => Promise<void>;
  onResetDietStats: () => Promise<void>;
}

const GROUP_BAR_COLORS: Record<DietStrategyId, string> = {
  cache_dedup: 'var(--slate-ink)',
  code_slice: 'var(--ok)',
  log_compress: 'var(--accent)',
  compaction: 'var(--muted)',
};

function formatTokenShort(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function TokenSavingsPopover({
  dietLedger,
  usedTokens,
  bypassNextTurn,
  loadingDiet,
  onToggleBypassNextTurn,
  onToggleDietPaused,
  onResetDietStats,
}: TokenSavingsPopoverProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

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

  const summary = useMemo(
    () => computeDietSummary(dietLedger, usedTokens),
    [dietLedger, usedTokens]
  );

  const isBypassedOrPaused = bypassNextTurn || summary.dietPaused;
  const barRatio =
    summary.totalSavedTokens > 0
      ? Math.min(1, Math.max(0.16, (summary.savingsPct ?? 28) / 100))
      : 0;

  const triggerLabel = bypassNextTurn
    ? 'Token diet bypassed for next turn'
    : summary.dietPaused
      ? 'Token diet paused for this session'
      : summary.totalSavedTokens > 0
        ? `Token diet saved ${formatTokenShort(summary.totalSavedTokens)} tokens${summary.savingsPct != null ? ` (${summary.savingsPct}%)` : ''}`
        : 'Token diet running automatically';

  return (
    <div ref={popoverRef} className="relative">
      <button
        type="button"
        data-testid="token-diet-indicator"
        data-diet-state={
          bypassNextTurn ? 'raw' : summary.dietPaused ? 'paused' : summary.totalSavedTokens > 0 ? 'saved' : 'ready'
        }
        aria-expanded={popoverOpen}
        aria-label={triggerLabel}
        title={triggerLabel}
        onClick={() => setPopoverOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 transition-colors hover:bg-[var(--bg-elevated)] cursor-pointer whitespace-nowrap"
      >
        {bypassNextTurn ? (
          <>
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--warn)]" />
            <span className="font-hand text-[15px] leading-normal text-[var(--warn)]">
              diet raw
            </span>
          </>
        ) : summary.dietPaused ? (
          <>
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--warn)]" />
            <span className="font-hand text-[15px] leading-normal text-[var(--warn)]">
              diet paused
            </span>
          </>
        ) : summary.totalSavedTokens > 0 ? (
          <>
            <span
              aria-hidden="true"
              className="relative h-[5px] w-10 overflow-hidden rounded-full bg-[var(--border-ink)]/55"
            >
              <span
                className="block h-full w-full origin-left rounded-full bg-[var(--ok)] transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                style={{ transform: `scaleX(${barRatio})` }}
              />
            </span>
            <span className="inline-flex items-baseline gap-1">
              <span className="font-hand text-[15px] leading-normal text-[var(--ok)]">saved</span>
              <span
                data-testid="token-diet-readout"
                className="font-mono-tabular text-[11px] leading-normal text-[var(--ink-secondary)]"
              >
                {formatTokenShort(summary.totalSavedTokens)}
                {summary.savingsPct != null ? ` · ${summary.savingsPct}%` : ''}
              </span>
            </span>
          </>
        ) : (
          <>
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--ok)]/75" />
            <span className="font-hand text-[15px] leading-normal text-[var(--muted)]">
              diet auto
            </span>
          </>
        )}
      </button>

      {popoverOpen && (
        <div
          role="dialog"
          aria-label="Token diet savings breakdown"
          data-testid="token-diet-popover"
          className="agent-p-paper-sheet agent-p-popover-in absolute left-1/2 top-full z-40 mt-2 w-[min(336px,calc(100vw-2rem))] -translate-x-1/2 space-y-2.5 rounded-xl p-3.5 font-sans text-[12px] text-[var(--ink)]"
        >
          {/* Header */}
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span className="font-hand text-[18px] leading-none text-[var(--ink)]">
                Token Diet
              </span>
              <span
                className={`font-mono-tabular text-[10.5px] ${
                  isBypassedOrPaused ? 'text-[var(--warn)]' : 'text-[var(--muted)]'
                }`}
              >
                {bypassNextTurn ? 'next turn raw' : summary.dietPaused ? 'paused' : 'auto'}
              </span>
            </div>

            <span
              data-testid="diet-popover-total"
              className={`font-mono-tabular text-[11.5px] font-medium ${
                summary.totalSavedTokens > 0 ? 'text-[var(--ok)]' : 'text-[var(--muted)]'
              }`}
            >
              {summary.totalSavedTokens > 0
                ? `${formatTokenShort(summary.totalSavedTokens)} saved${summary.savingsPct != null ? ` · −${summary.savingsPct}%` : ''}`
                : '0 tok'}
            </span>
          </div>

          {/* 4 Strategy Breakdown Bars */}
          <div className="space-y-2 border-t border-dashed border-[var(--border-ink)]/60 pt-2">
            {summary.groups.map((group) => {
              const widthPct =
                summary.totalSavedTokens > 0 && group.tokens > 0
                  ? Math.max(4, group.sharePct)
                  : 0;
              return (
                <div key={group.id} data-testid={`diet-group-${group.id}`} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2 text-[11px]">
                    <span className="font-hand text-[14.5px] leading-none text-[var(--ink-secondary)]">
                      {group.label}
                    </span>
                    <span className="font-mono-tabular text-[var(--ink-secondary)]">
                      {formatTokenShort(group.tokens)}
                      {summary.totalSavedTokens > 0 && (
                        <span className="ml-1 text-[var(--muted)]">({group.sharePct}%)</span>
                      )}
                    </span>
                  </div>
                  <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--border)]">
                    <div
                      className="h-full rounded-full transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                      style={{
                        width: `${widthPct}%`,
                        backgroundColor: GROUP_BAR_COLORS[group.id],
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Recent Diet Actions */}
          <div className="space-y-1.5 border-t border-dashed border-[var(--border-ink)]/60 pt-2">
            <div className="flex items-center justify-between">
              <span className="font-hand text-[14.5px] leading-none text-[var(--muted)]">
                Recent savings
              </span>
              {summary.recentEvents.length > 0 && (
                <span className="font-mono-tabular text-[10.5px] text-[var(--muted)]">
                  last {Math.min(5, summary.recentEvents.length)}
                </span>
              )}
            </div>

            {summary.recentEvents.length === 0 ? (
              <p className="text-[11px] leading-relaxed text-[var(--muted)]">
                Runs quietly in the background: caches prompt prefixes, deduplicates repeated
                context, slices TS/JS/Rust/Go/Py files, and compresses verbose logs.
              </p>
            ) : (
              <ul className="space-y-1">
                {summary.recentEvents.slice(0, 5).map((ev) => {
                  const isOpen = expandedEventId === ev.id;
                  return (
                    <li
                      key={ev.id}
                      className="rounded-md border border-transparent bg-[var(--bg-elevated)]/55 transition-colors hover:border-[var(--border-ink)]/60"
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedEventId((cur) => (cur === ev.id ? null : ev.id))}
                        className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-[11px] cursor-pointer"
                      >
                        <span className="flex min-w-0 items-center gap-1 text-[var(--ink)]">
                          {isOpen ? (
                            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--muted)]" />
                          ) : (
                            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--muted)]" />
                          )}
                          <span className="truncate font-mono-tabular">{ev.label}</span>
                        </span>
                        <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--ok)]">
                          −{formatTokenShort(ev.saved_tokens)}
                        </span>
                      </button>

                      {isOpen && (
                        <div className="space-y-1.5 border-t border-dashed border-[var(--border-ink)]/45 px-2.5 py-2 text-[11px] text-[var(--ink-secondary)]">
                          <div className="flex items-center justify-between font-mono-tabular text-[10.5px] text-[var(--muted)]">
                            <span>
                              {formatTokenShort(ev.original_tokens)} →{' '}
                              {formatTokenShort(ev.compressed_tokens)} tok
                            </span>
                            {ev.language && <span>{ev.language}</span>}
                          </div>
                          {ev.preview_note && (
                            <div className="text-[11px] text-[var(--ink-secondary)]">
                              {ev.preview_note}
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              if (!bypassNextTurn) onToggleBypassNextTurn();
                              setPopoverOpen(false);
                            }}
                            className="font-hand text-[14px] leading-none text-[var(--accent)] hover:underline cursor-pointer"
                          >
                            Send next turn raw →
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Footer Controls: Bypass Next Turn · Pause Session · Reset */}
          <div className="flex items-center justify-between gap-1.5 border-t border-dashed border-[var(--border-ink)]/60 pt-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="diet-popover-raw-btn"
                aria-pressed={bypassNextTurn}
                onClick={onToggleBypassNextTurn}
                className={`rounded-md border px-2 py-1 font-hand text-[14px] leading-none transition-colors cursor-pointer ${
                  bypassNextTurn
                    ? 'border-[var(--warn)] bg-[var(--warn)]/15 text-[var(--warn)]'
                    : 'border-[var(--border-ink)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                }`}
              >
                {bypassNextTurn ? 'Raw armed' : 'Next turn raw'}
              </button>

              <button
                type="button"
                data-testid="diet-popover-pause-btn"
                aria-pressed={summary.dietPaused}
                disabled={loadingDiet}
                onClick={() => void onToggleDietPaused(!summary.dietPaused)}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-hand text-[14px] leading-none transition-colors cursor-pointer disabled:opacity-45 ${
                  summary.dietPaused
                    ? 'border-[var(--warn)] bg-[var(--warn)]/15 text-[var(--warn)]'
                    : 'border-[var(--border-ink)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                }`}
              >
                {summary.dietPaused ? (
                  <>
                    <Play className="h-3 w-3" />
                    <span>Resume</span>
                  </>
                ) : (
                  <>
                    <Pause className="h-3 w-3" />
                    <span>Pause</span>
                  </>
                )}
              </button>
            </div>

            <button
              type="button"
              data-testid="diet-popover-reset-btn"
              disabled={loadingDiet || summary.totalSavedTokens === 0}
              onClick={() => void onResetDietStats()}
              title="Reset saved token counters"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-hand text-[14px] leading-none text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer disabled:opacity-40"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
