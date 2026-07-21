import { useEffect, useRef, type ReactNode } from 'react';
import { BookOpen, FlaskConical, Maximize2, Terminal } from 'lucide-react';
import { computeCompanionBleedGeometry } from '../engine/companionBleed';
import { HardwareLed } from './HardwareOrnaments';
import { SunMoonToggle } from './SunMoonToggle';
import { formatShortcutLabel, onApplePlatform } from '../engine/keyboardShortcuts';
const keyLabel = (s: string) => formatShortcutLabel(s, onApplePlatform());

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
  stubMode?: boolean;
  onToggleStubMode?: () => void;
  children: ReactNode;
}

export function CompanionCardSurface({
  runtimeName,
  runtimeQuota,
  activeThreadCount,
  theme,
  onChangeTheme,
  onOpenDebugTerminal,
  onOpenSheet,
  onExpand,
  stubMode = false,
  onToggleStubMode,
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

  const isOffline = runtimeQuota === 'offline';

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
        className="rat-companion-shell rat-surface-expand w-full max-w-[740px]"
      >
        <div
          aria-hidden="true"
          data-testid="companion-bleed"
          className="rat-companion-bleed"
        />
        <div
          data-testid="companion-card"
          className="rat-companion-card relative w-full overflow-hidden p-4 sm:p-5"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 px-1">
            <div className="flex min-w-0 items-center gap-2.5 whitespace-nowrap">
              <div className="owca-recessed-slot inline-flex items-center gap-1.5 px-2.5 py-1">
                <HardwareLed tone={isOffline ? 'amber' : 'teal'} size="xs" />
                <span className="truncate text-[11.5px] font-semibold text-[#e6fffc]">
                  {runtimeName}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {onToggleStubMode && (
                <button
                  type="button"
                  data-testid="companion-stub-mode-btn"
                  aria-pressed={stubMode}
                  onClick={onToggleStubMode}
                  title={
                    stubMode
                      ? 'Stubs Mode ON (0 paid API) — click to switch back to Live'
                      : 'Enable Stubs Mode (test without any paid API)'
                  }
                  className={`h-8 gap-1.5 px-2.5 text-[12px] whitespace-nowrap ${
                    stubMode
                      ? 'rat-hand-btn owca-btn-amber'
                      : 'rat-sticker-btn'
                  }`}
                >
                  <FlaskConical className={`h-3.5 w-3.5 ${stubMode ? '' : 'text-[var(--accent)]'}`} />
                  <span>{stubMode ? 'Stubs On' : 'Stubs'}</span>
                </button>
              )}
              {onOpenDebugTerminal && (
                <button
                  type="button"
                  data-testid="companion-debug-terminal-btn"
                  onClick={onOpenDebugTerminal}
                  aria-label="Open Terminal"
                  title="Terminal (⌃`)"
                  className="rat-sticker-btn h-8 w-8 p-0 text-[var(--accent)]"
                >
                  <Terminal className="h-3.5 w-3.5" />
                </button>
              )}

              <SunMoonToggle theme={theme} onChange={onChangeTheme} compact />

              <button
                type="button"
                data-testid="posture-sheet-btn"
                onClick={onOpenSheet}
                aria-label="Open Floating Sheet"
                title="Focused Sheet"
                className="rat-sticker-btn h-8 px-3 text-[12px]"
              >
                <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>
                  Sheet{activeThreadCount > 0 ? ` · ${activeThreadCount}` : ''}
                </span>
              </button>

              <button
                type="button"
                data-testid="posture-workbench-btn"
                onClick={onExpand}
                aria-label="Expand to Full-Screen Workbench"
                title="Full Workbench"
                className="rat-hand-btn rat-hand-btn-primary h-8 px-3.5 text-[12px]"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span>Full</span>
              </button>
            </div>
          </div>

          {/* Clean Calm Prompt Surface */}
          <div className="rounded-[12px] border border-[#10262a]/45 bg-[var(--sticker)] p-4 sm:p-5 dark:border-[#1e4c54]">
            <div className="mb-3.5 space-y-1">
              <h1 className="font-display text-[21px] font-extrabold leading-[1.2] tracking-[-0.02em] text-[var(--ink)] sm:text-[23px]">
                What should we build next?
              </h1>
              <p className="text-[12.5px] text-[var(--muted)]">
                Ask anything, run a command with <code className="font-mono-tabular text-[var(--accent)]">/</code>, or press{' '}
                <kbd className="rat-shortcut-keycap mx-0.5 inline-flex align-middle">{keyLabel('⌘K')}</kbd>.
              </p>
            </div>

            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
