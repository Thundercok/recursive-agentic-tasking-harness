import { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FlaskConical,
  HelpCircle,
  Layers,
  RefreshCw,
  Sparkles,
  SunMoon,
  X,
} from 'lucide-react';
import type {
  ActiveRoute,
  DeskVisibility,
  Mood,
} from '../types';
import type { CompanionPresenceState, CompanionState } from '../engine/companionState';

interface HealthSnapshot {
  ok: boolean;
  geminiConfigured?: boolean;
  pythonAvailable?: boolean;
  hasRatCore?: boolean;
  error?: string;
}

interface DebugLabDrawerProps {
  enabled: boolean;
  onDisable: () => void;
  mood: Mood;
  onToggleMood: () => void;
  isDesktopShell: boolean;
  showWallpaper: boolean;
  onToggleWallpaper: () => void;
  slowMo: boolean;
  onToggleSlowMo: () => void;
  calm: boolean;
  onToggleCalm: () => void;
  deskVisibility: DeskVisibility;
  onChangeVisibility: (next: DeskVisibility) => void;
  activeRoute: ActiveRoute | null;
  docCount: number;
  noteCount: number;
  onPokeMascot: () => void;
  companionState: CompanionState;
  onSelectCompanionMode: (mode: CompanionPresenceState) => void;
  onOpenQuickHelp: () => void;
}

export function DebugLabDrawer({
  enabled,
  onDisable,
  mood,
  onToggleMood,
  isDesktopShell,
  showWallpaper,
  onToggleWallpaper,
  slowMo,
  onToggleSlowMo,
  calm,
  onToggleCalm,
  deskVisibility,
  onChangeVisibility,
  activeRoute,
  docCount,
  noteCount,
  onPokeMascot,
  companionState,
  onSelectCompanionMode,
  onOpenQuickHelp,
}: DebugLabDrawerProps) {
  const [expanded, setExpanded] = useState(true);
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const checkHealth = useCallback(async () => {
    setCheckingHealth(true);
    try {
      const resp = await fetch('/api/health');
      const data = await resp.json();
      setHealth({
        ok: resp.ok,
        geminiConfigured: Boolean(data.hasGeminiKey),
        pythonAvailable: Boolean(data.hasPythonBridge),
        hasRatCore: Boolean(data.hasRatCore),
      });
    } catch (err) {
      setHealth({
        ok: false,
        error: err instanceof Error ? err.message : 'unreachable',
      });
    } finally {
      setCheckingHealth(false);
    }
  }, []);

  useEffect(() => {
    if (enabled && health === null) {
      void checkHealth();
    }
  }, [enabled, health, checkHealth]);

  if (!enabled) return null;

  return (
    <aside
      aria-label="Chuột Lab Debug Mode"
      data-testid="debug-lab-root"
      className="fixed bottom-4 left-4 z-50 max-w-[calc(100vw-2rem)] font-sans"
    >
      {!expanded ? (
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="debug-lab-toggle"
            onClick={() => setExpanded(true)}
            className="die-cut inline-flex cursor-pointer items-center gap-2 rounded-full px-3.5 py-1.5 font-hand text-[15.5px] text-[var(--ink)]"
          >
            <FlaskConical className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>chuột lab</span>
            <span className="font-mono-tabular text-[10.5px] text-[var(--muted)]">
              {mood} · {deskVisibility}
            </span>
            <ChevronUp className="h-3.5 w-3.5 text-[var(--muted)]" />
          </button>
          <button
            type="button"
            aria-label="Tắt Debug Mode"
            onClick={onDisable}
            className="die-cut inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--muted)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div
          data-testid="debug-lab-drawer"
          className="debug-drawer-enter linen-notebook-panel w-[320px] max-w-[calc(100vw-2rem)] overflow-hidden p-3.5 text-[12px] text-[var(--ink)]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] pb-2">
            <div className="flex items-center gap-1.5">
              <FlaskConical className="h-4 w-4 text-[var(--accent)]" />
              <span className="font-hand text-[19px] leading-none text-[var(--ink)]">
                chuột lab
              </span>
              <span className="font-mono-tabular text-[10px] text-[var(--accent)]">preview</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="debug-lab-collapse"
                onClick={() => setExpanded(false)}
                aria-label="Thu gọn Chuột Lab"
                className="rat-hand-btn h-7 w-7"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                data-testid="debug-lab-close"
                onClick={onDisable}
                aria-label="Tắt Chuột Lab"
                title="Tắt Debug Mode (Alt+Shift+D)"
                className="rat-hand-btn h-7 w-7"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-2.5 max-h-[65vh] space-y-3 overflow-y-auto pr-0.5">
            {/* Lighting, Motion & Companion Placement */}
            <div>
              <div className="mb-1.5 text-[11px] font-semibold text-[var(--muted)]">
                ÁNH SÁNG & TRẠNG THÁI SHELL
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  data-testid="debug-toggle-mood"
                  onClick={onToggleMood}
                  className="rat-hand-btn px-2.5 py-1 text-[11.5px]"
                >
                  <SunMoon className="h-3.5 w-3.5 text-[var(--honey)]" />
                  <span>{mood === 'linen' ? 'Linen → Lantern' : 'Lantern → Linen'}</span>
                </button>
                <button
                  type="button"
                  data-testid="debug-toggle-wallpaper"
                  onClick={onToggleWallpaper}
                  className={`rat-hand-btn px-2.5 py-1 text-[11.5px] ${
                    !showWallpaper ? 'border-[var(--accent)] font-semibold' : ''
                  }`}
                >
                  <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>{showWallpaper ? 'Nền: bật' : 'Trong suốt'}</span>
                </button>
                <button
                  type="button"
                  data-testid="debug-toggle-slowmo"
                  onClick={onToggleSlowMo}
                  className={`rat-hand-btn px-2.5 py-1 text-[11.5px] ${
                    slowMo ? 'border-[var(--accent)] font-semibold' : ''
                  }`}
                >
                  <span>Slow-mo</span>
                </button>
                <button
                  type="button"
                  data-testid="debug-toggle-calm"
                  onClick={onToggleCalm}
                  className={`rat-hand-btn px-2.5 py-1 text-[11.5px] ${
                    calm ? 'border-[var(--accent)] font-semibold' : ''
                  }`}
                >
                  <span>Calm</span>
                </button>
                <button
                  type="button"
                  data-testid="debug-poke-chuot"
                  onClick={onPokeMascot}
                  className="rat-hand-btn px-2.5 py-1 text-[11.5px]"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[var(--blush)]" />
                  <span>Chọc Chuột</span>
                </button>
                <button
                  type="button"
                  data-testid="debug-open-quick-help"
                  onClick={onOpenQuickHelp}
                  className="rat-hand-btn px-2.5 py-1 text-[11.5px]"
                >
                  <HelpCircle className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Phím tắt (?)</span>
                </button>
              </div>

              <div className="mt-2 flex items-center gap-1">
                {(['whisper', 'full', 'pocket'] as DeskVisibility[]).map((vis) => (
                  <button
                    key={vis}
                    type="button"
                    data-testid={`debug-vis-${vis}`}
                    onClick={() => onChangeVisibility(vis)}
                    className={`flex-1 cursor-pointer rounded-full border px-2 py-0.5 font-mono-tabular text-[11px] transition-colors ${
                      deskVisibility === vis
                        ? 'border-[var(--line)] bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'border-[var(--hairline)] bg-[var(--sticker)] text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {vis}
                  </button>
                ))}
              </div>

              <div className="mt-1.5 grid grid-cols-2 gap-1">
                {(
                  [
                    ['desk_center', 'center'],
                    ['corner_peek', 'corner'],
                    ['behind_window', 'behind'],
                    ['smart_dodge', 'dodge'],
                  ] as Array<[CompanionPresenceState, string]>
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    data-testid={`debug-companion-${mode}`}
                    onClick={() => onSelectCompanionMode(mode)}
                    className={`cursor-pointer rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] transition-colors ${
                      companionState.mode === mode
                        ? 'border-[var(--line)] bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'border-[var(--hairline)] bg-[var(--sticker)] text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Live Health */}
            <div className="border-t border-[var(--hairline)] pt-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-[var(--muted)]">
                <span>TRẠNG THÁI LIVE</span>
                <button
                  type="button"
                  data-testid="debug-refresh-health"
                  onClick={() => void checkHealth()}
                  className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-[var(--accent)] hover:underline"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingHealth ? 'animate-spin' : ''}`} />
                  <span>/api/health</span>
                </button>
              </div>
              <div
                data-testid="debug-state-grid"
                className="grid grid-cols-2 gap-x-2 gap-y-1 rounded-xl border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--sticker)_78%,transparent)] p-2 font-mono-tabular text-[10.5px]"
              >
                <div>
                  <span className="text-[var(--muted)]">route: </span>
                  <span>{activeRoute?.kind ?? 'none'}</span>
                </div>
                <div>
                  <span className="text-[var(--muted)]">mood: </span>
                  <span>{mood}</span>
                </div>
                <div>
                  <span className="text-[var(--muted)]">shell: </span>
                  <span>{isDesktopShell ? 'desktop' : 'browser'}</span>
                </div>
                <div>
                  <span className="text-[var(--muted)]">store: </span>
                  <span>
                    {docCount}f · {noteCount}n
                  </span>
                </div>
                <div className="col-span-2">
                  <span className="text-[var(--muted)]">companion: </span>
                  <span>
                    {companionState.mode} · {companionState.activeCorner}
                    {companionState.dodged ? ' (dodged)' : ''}
                  </span>
                </div>
                <div className="col-span-2">
                  <span className="text-[var(--muted)]">api: </span>
                  {health ? (
                    health.ok ? (
                      <span>
                        rat_core={health.hasRatCore ? 'on' : 'off'} · gemini=
                        {health.geminiConfigured ? 'on' : 'off'}
                      </span>
                    ) : (
                      <span className="text-[var(--warn)]">offline ({health.error})</span>
                    )
                  ) : (
                    <span>checking…</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
