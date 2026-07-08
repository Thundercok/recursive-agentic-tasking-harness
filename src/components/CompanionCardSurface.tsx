import { useEffect, useRef, type ReactNode } from 'react';
import { BookOpen, Keyboard, Maximize2, Terminal } from 'lucide-react';
import { computeCompanionBleedGeometry } from '../engine/companionBleed';
import { SunMoonToggle } from './SunMoonToggle';

export interface CompanionPrepaidSummary {
  usedTokens: number;
  balanceTokens: number;
}

interface CompanionCardSurfaceProps {
  runtimeName: string;
  runtimeQuota: string | null;
  prepaidQuota: CompanionPrepaidSummary | null;
  activeThreadCount: number;
  theme: 'dark' | 'light';
  onChangeTheme: (theme: 'dark' | 'light') => void;
  onOpenShortcuts: () => void;
  onOpenDebugTerminal?: () => void;
  onOpenSheet: () => void;
  onExpand: () => void;
  children: ReactNode;
}

function formatTokenCompact(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)}k`;
  return String(v);
}

export function CompanionCardSurface({
  runtimeName,
  runtimeQuota,
  prepaidQuota,
  activeThreadCount,
  theme,
  onChangeTheme,
  onOpenShortcuts,
  onOpenDebugTerminal,
  onOpenSheet,
  onExpand,
  children,
}: CompanionCardSurfaceProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const insetRef = useRef({ x: 78, y: 78 });

  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;

    const applyBleedGeometry = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const geo = computeCompanionBleedGeometry({
        width: rect.width,
        height: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      insetRef.current = { x: geo.insetX, y: geo.insetY };
      el.style.setProperty('--bleed-aspect', String(geo.aspectRatio));
      el.style.setProperty('--bleed-inset-x', `${geo.insetX}px`);
      el.style.setProperty('--bleed-inset-y', `${geo.insetY}px`);
      el.style.setProperty('--bleed-mask-rx', `${geo.maskRxPct}%`);
      el.style.setProperty('--bleed-mask-ry', `${geo.maskRyPct}%`);
      el.style.setProperty('--bleed-stop-core', `${geo.coreStopPct}%`);
      el.style.setProperty('--bleed-stop-mid', `${geo.midStopPct}%`);
      el.dataset.bleedAspect = String(geo.aspectRatio);
      el.dataset.bleedRx = `${geo.maskRxPct}%`;
      el.dataset.bleedRy = `${geo.maskRyPct}%`;
    };

    applyBleedGeometry();

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(applyBleedGeometry) : null;
    observer?.observe(el);
    window.addEventListener('resize', applyBleedGeometry, { passive: true });

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', applyBleedGeometry);
    };
  }, []);

  return (
    <div className="flex h-full w-full flex-col items-center justify-center overflow-hidden px-4 py-6">
      <div
        ref={shellRef}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const { x: padX, y: padY } = insetRef.current;
          const xPct = Math.max(
            14,
            Math.min(86, ((e.clientX - rect.left + padX) / (rect.width + padX * 2)) * 100)
          );
          const yPct = Math.max(
            16,
            Math.min(84, ((e.clientY - rect.top + padY) / (rect.height + padY * 2)) * 100)
          );
          e.currentTarget.style.setProperty('--ink-x', `${xPct.toFixed(1)}%`);
          e.currentTarget.style.setProperty('--ink-y', `${yPct.toFixed(1)}%`);
        }}
        onPointerLeave={(e) => {
          e.currentTarget.style.setProperty('--ink-x', '50%');
          e.currentTarget.style.setProperty('--ink-y', '50%');
        }}
        className="agent-p-companion-shell agent-p-surface-expand w-full max-w-[720px]"
      >
        <div
          aria-hidden="true"
          data-testid="companion-bleed"
          className="agent-p-companion-bleed"
        />
        <div data-testid="companion-card" className="agent-p-companion-card w-full p-5 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 border-b border-dashed border-[var(--border-ink)]/65 pb-3.5">
            <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
              <span className="font-hand text-[24px] leading-normal text-[var(--ink)]">
                Agent-P desk
              </span>
              <span aria-hidden="true" className="text-[var(--border-ink)]">
                ·
              </span>
              <span className="truncate font-hand text-[15.5px] leading-normal text-[var(--ink-secondary)]">
                {runtimeName}
                {runtimeQuota ? (
                  <span
                    className={
                      /\d/.test(runtimeQuota)
                        ? ' ml-1.5 font-mono-tabular text-[11px] leading-normal text-[var(--muted)]'
                        : ' ml-1 text-[var(--muted)]'
                    }
                  >
                    {runtimeQuota === 'offline' ? '(offline)' : `· ${runtimeQuota}`}
                  </span>
                ) : null}
              </span>
              {prepaidQuota && (
                <>
                  <span aria-hidden="true" className="hidden text-[var(--border-ink)] sm:inline">
                    ·
                  </span>
                  <span className="hidden items-baseline gap-1.5 sm:inline-flex">
                    <span className="font-hand text-[15.5px] leading-normal text-[var(--ok)]">
                      prepaid
                    </span>
                    <span className="font-mono-tabular text-[11px] leading-normal text-[var(--ok)]">
                      {formatTokenCompact(prepaidQuota.usedTokens)}/
                      {formatTokenCompact(prepaidQuota.balanceTokens)}
                    </span>
                  </span>
                </>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-testid="companion-shortcuts-btn"
                onClick={onOpenShortcuts}
                aria-label="Keyboard shortcuts (⌘/)"
                title="Keyboard shortcuts (⌘/)"
                className="agent-p-sticker-btn h-8 w-8 p-0"
              >
                <Keyboard className="h-3.5 w-3.5 text-[var(--accent)]" />
              </button>

              {onOpenDebugTerminal && (
                <button
                  type="button"
                  data-testid="companion-debug-terminal-btn"
                  onClick={onOpenDebugTerminal}
                  aria-label="Open Dev Debug Terminal"
                  title="Dev Debug Terminal (⌃` · dev only)"
                  className="agent-p-sticker-btn h-8 w-8 p-0"
                >
                  <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
                </button>
              )}

              <SunMoonToggle theme={theme} onChange={onChangeTheme} />

              <button
                type="button"
                data-testid="posture-sheet-btn"
                onClick={onOpenSheet}
                aria-label="Open Floating Desk Sheet"
                title="Open focused Floating Desk Sheet (middle mode)"
                className="agent-p-sticker-btn h-8 px-3"
              >
                <BookOpen className="h-3 w-3 text-[var(--accent)]" />
                <span className="inline-flex items-baseline gap-1 font-hand text-[15px] leading-normal">
                  <span>Sheet</span>
                  {activeThreadCount > 0 ? (
                    <span className="font-mono-tabular text-[11px] leading-normal text-[var(--muted)]">
                      · {activeThreadCount}
                    </span>
                  ) : null}
                </span>
              </button>

              <button
                type="button"
                data-testid="posture-workbench-btn"
                onClick={onExpand}
                aria-label="Expand to Full-Screen Workbench"
                title="Expand into Full-Screen Workbench with sidebar"
                className="agent-p-sticker-btn agent-p-hand-btn-soft h-8 px-3"
              >
                <Maximize2 className="h-3 w-3 text-[var(--accent)]" />
                <span className="font-hand text-[15px] leading-normal">Full</span>
              </button>
            </div>
          </div>

          <div className="mb-4 space-y-1">
            <h1 className="font-hand text-[29px] leading-[1.14] text-[var(--ink)] sm:text-[32px]">
              what should we build or verify next?
            </h1>
            <p className="text-[13px] leading-relaxed text-[var(--muted)]">
              Submit a prompt to unfold the floating desk sheet, expand to full workbench, or press{' '}
              <kbd className="font-mono-tabular text-[11.5px] text-[var(--ink-secondary)]">
                ⌘K
              </kbd>{' '}
              to jump anywhere.
            </p>
          </div>

          {children}
        </div>
      </div>
    </div>
  );
}
