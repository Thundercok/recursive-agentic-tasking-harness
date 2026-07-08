import { Check, ChevronDown, Swords } from 'lucide-react';
import {
  RAT_CORE_LANES,
  type RatCoreAgentName,
  type RatCoreLaneSelection,
  type RatCoreModelOption,
  type RuntimeStatusItem,
} from '../engine/ratCoreBridge';
import { getLaneAccent } from '../engine/raceProgress';
import {
  RAT_CORE_EFFORTS,
  RAT_CORE_MODES,
  type RatCoreEffortLevel,
  type RatCoreSessionMode,
} from '../hooks/useRatCore';

export type ComposerPopoverId = 'mode' | 'lane' | 'model' | 'effort' | 'race' | null;

const MODE_ACCENT: Record<RatCoreSessionMode, string> = {
  build: 'text-[var(--ok)]',
  plan: 'text-[var(--warn)]',
  architect: 'text-[var(--slate-ink)]',
  ask: 'text-[var(--accent)]',
};

const MODE_DESC: Record<RatCoreSessionMode, string> = {
  build: 'edit & verify',
  plan: 'read-only steps',
  architect: 'system design',
  ask: 'direct Q&A',
};

const EFFORT_DESC: Record<RatCoreEffortLevel, string> = {
  low: 'quick pass',
  medium: 'balanced',
  high: 'deep check',
  xhigh: 'extra deep',
  max: 'thorough',
};

interface ComposerLeftPopoversProps {
  openMenu: ComposerPopoverId;
  onToggleMenu: (id: Exclude<ComposerPopoverId, null>) => void;
  onCloseMenu: () => void;
  sessionMode: RatCoreSessionMode;
  onChangeMode: (mode: RatCoreSessionMode) => void;
  pinnedLane: RatCoreLaneSelection;
  onSelectLane: (lane: RatCoreLaneSelection) => void;
  selectedModel: string;
  availableModels: RatCoreModelOption[];
  onSelectModel: (model: string) => void;
  effort: RatCoreEffortLevel;
  onSelectEffort: (effort: RatCoreEffortLevel) => void;
  runtimes: RuntimeStatusItem[];
}

export function ComposerLeftPopovers({
  openMenu,
  onToggleMenu,
  onCloseMenu,
  sessionMode,
  onChangeMode,
  pinnedLane,
  onSelectLane,
  selectedModel,
  availableModels,
  onSelectModel,
  effort,
  onSelectEffort,
  runtimes,
}: ComposerLeftPopoversProps) {
  const activeModelOption = availableModels.find((m) => m.slug === selectedModel);
  const activeModelLabel =
    !activeModelOption || activeModelOption.slug === 'default'
      ? 'default model'
      : activeModelOption.label;

  return (
    <div className="flex min-w-0 items-center gap-1">
      {/* 1. Mode popover */}
      <div className="relative">
        <button
          type="button"
          data-testid="composer-mode-select"
          aria-label="Execution mode"
          aria-haspopup="listbox"
          aria-expanded={openMenu === 'mode'}
          title="Execution mode (Shift+Tab to cycle)"
          onClick={() => onToggleMenu('mode')}
          className={`rat-inline-trigger font-hand text-[15.5px] ${MODE_ACCENT[sessionMode]}`}
        >
          <span>{sessionMode}</span>
          <ChevronDown
            aria-hidden="true"
            className={`h-3 w-3 opacity-65 transition-transform duration-150 ${
              openMenu === 'mode' ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openMenu === 'mode' && (
          <div
            role="listbox"
            aria-label="Choose execution mode"
            className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 w-[min(196px,calc(100vw-2.5rem))] rounded-xl p-1.5"
          >
            {RAT_CORE_MODES.map((m) => {
              const active = m === sessionMode;
              return (
                <button
                  key={m}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChangeMode(m);
                    onCloseMenu();
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                    active ? 'bg-[var(--accent-subtle)]' : 'hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <div className="flex items-baseline gap-2">
                    <span className={`font-hand text-[15.5px] leading-none ${MODE_ACCENT[m]}`}>
                      {m}
                    </span>
                    <span className="text-[11px] text-[var(--muted)]">{MODE_DESC[m]}</span>
                  </div>
                  {active && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <span aria-hidden="true" className="text-[var(--border-ink)]">
        ·
      </span>

      {/* 2. Agent lane popover */}
      <div className="relative">
        <button
          type="button"
          data-testid="composer-lane-select"
          aria-label="Agent routing lane"
          aria-haspopup="listbox"
          aria-expanded={openMenu === 'lane'}
          onClick={() => onToggleMenu('lane')}
          className="rat-inline-trigger font-hand text-[15.5px] text-[var(--ink-secondary)] hover:text-[var(--ink)]"
        >
          <span>{pinnedLane}</span>
          <ChevronDown
            aria-hidden="true"
            className={`h-3 w-3 opacity-60 transition-transform duration-150 ${
              openMenu === 'lane' ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openMenu === 'lane' && (
          <div
            role="listbox"
            aria-label="Choose agent routing lane"
            className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 w-[min(190px,calc(100vw-2.5rem))] rounded-xl p-1.5"
          >
            {(['auto', ...RAT_CORE_LANES] as RatCoreLaneSelection[]).map((lane) => {
              const active = lane === pinnedLane;
              const rt =
                lane === 'auto'
                  ? null
                  : runtimes.find((r) => r.name === lane) ??
                    (lane === 'agy-cheap' || lane === 'agy-orch'
                      ? runtimes.find((r) => r.name === 'agy-gemini')
                      : undefined);
              return (
                <button
                  key={lane}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onSelectLane(lane);
                    onCloseMenu();
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                    active ? 'bg-[var(--accent-subtle)]' : 'hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <div className="flex items-baseline gap-1.5 truncate">
                    <span className="font-hand text-[15.5px] leading-none text-[var(--ink)]">
                      {lane}
                    </span>
                    {rt && !rt.available && (
                      <span className="font-hand text-[12.5px] text-[var(--muted)]">offline</span>
                    )}
                  </div>
                  {active && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Live Model popover (from rat_core.models) */}
      {availableModels.length > 1 && (
        <>
          <span aria-hidden="true" className="hidden text-[var(--border-ink)] sm:inline">
            ·
          </span>
          <div className="relative hidden sm:block">
            <button
              type="button"
              data-testid="composer-model-select"
              aria-label="Model override"
              aria-haspopup="listbox"
              aria-expanded={openMenu === 'model'}
              title="Model override"
              onClick={() => onToggleMenu('model')}
              className="rat-inline-trigger max-w-[152px] font-hand text-[15.5px] text-[var(--muted)] hover:text-[var(--ink)]"
            >
              <span className="truncate">{activeModelLabel}</span>
              <ChevronDown
                aria-hidden="true"
                className={`h-3 w-3 shrink-0 opacity-60 transition-transform duration-150 ${
                  openMenu === 'model' ? 'rotate-180' : ''
                }`}
              />
            </button>

            {openMenu === 'model' && (
              <div
                role="listbox"
                aria-label="Choose model override"
                className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 max-h-[240px] w-[min(224px,calc(100vw-2.5rem))] overflow-y-auto rounded-xl p-1.5"
              >
                {availableModels.map((opt) => {
                  const active = opt.slug === selectedModel;
                  const label = opt.slug === 'default' ? 'default model' : opt.label;
                  return (
                    <button
                      key={opt.slug}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => {
                        onSelectModel(opt.slug);
                        onCloseMenu();
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                        active ? 'bg-[var(--accent-subtle)]' : 'hover:bg-[var(--bg-elevated)]'
                      }`}
                    >
                      <span className="truncate font-hand text-[15px] leading-none text-[var(--ink)]">
                        {label}
                      </span>
                      {active && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      <span aria-hidden="true" className="hidden text-[var(--border-ink)] md:inline">
        ·
      </span>

      {/* 4. Reasoning effort popover */}
      <div className="relative hidden md:block">
        <button
          type="button"
          data-testid="composer-effort-select"
          aria-label="Reasoning effort"
          aria-haspopup="listbox"
          aria-expanded={openMenu === 'effort'}
          title="Reasoning effort"
          onClick={() => onToggleMenu('effort')}
          className="rat-inline-trigger font-hand text-[15.5px] text-[var(--muted)] hover:text-[var(--ink)]"
        >
          <span>{effort}</span>
          <ChevronDown
            aria-hidden="true"
            className={`h-3 w-3 opacity-60 transition-transform duration-150 ${
              openMenu === 'effort' ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openMenu === 'effort' && (
          <div
            role="listbox"
            aria-label="Choose reasoning effort"
            className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 w-[min(176px,calc(100vw-2.5rem))] rounded-xl p-1.5"
          >
            {RAT_CORE_EFFORTS.map((lvl) => {
              const active = lvl === effort;
              return (
                <button
                  key={lvl}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onSelectEffort(lvl);
                    onCloseMenu();
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                    active ? 'bg-[var(--accent-subtle)]' : 'hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <div className="flex items-baseline gap-2">
                    <span className="font-hand text-[15.5px] leading-none text-[var(--ink)]">
                      {lvl}
                    </span>
                    <span className="text-[11px] text-[var(--muted)]">{EFFORT_DESC[lvl]}</span>
                  </div>
                  {active && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

interface ComposerRaceControlProps {
  open: boolean;
  onToggleOpen: () => void;
  raceMode: boolean;
  raceLanes: RatCoreAgentName[];
  runtimes: RuntimeStatusItem[];
  onToggleRaceMode: () => void;
  onToggleRaceLane: (lane: RatCoreAgentName) => void;
}

export function ComposerRaceControl({
  open,
  onToggleOpen,
  raceMode,
  raceLanes,
  runtimes,
  onToggleRaceMode,
  onToggleRaceLane,
}: ComposerRaceControlProps) {
  return (
    <div className="relative flex items-center">
      <div
        className={`inline-flex h-9 items-center rounded-full border-[1.5px] transition-colors sm:h-8 ${
          raceMode
            ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--ink)] shadow-[0_2px_0_var(--sticker-edge)]'
            : 'border-[var(--line)] bg-[var(--sticker)] text-[var(--ink)] shadow-[0_2px_0_var(--sticker-edge)] hover:bg-[var(--bg-elevated)] dark:border-[var(--border-strong)]'
        }`}
      >
        <button
          type="button"
          data-testid="composer-race-toggle"
          aria-pressed={raceMode}
          onClick={onToggleRaceMode}
          title={
            raceMode
              ? `Parallel --race active (${raceLanes.join(' vs ')})`
              : 'Toggle parallel multi-agent --race mode (⌘⇧R)'
          }
          className="inline-flex h-full items-center gap-1.5 rounded-l-full pl-2.5 pr-1.5 font-hand text-[15px] leading-none whitespace-nowrap cursor-pointer"
        >
          <Swords
            className={`h-3.5 w-3.5 ${raceMode ? 'text-[var(--accent)]' : 'text-[var(--ink-secondary)]'}`}
            aria-hidden="true"
          />
          <span className="hidden sm:inline">
            {raceMode ? (
              <>
                race <span className="font-mono-tabular text-[11.5px]">{raceLanes.length}</span>
              </>
            ) : (
              'race'
            )}
          </span>
        </button>
        <button
          type="button"
          data-testid="composer-race-lanes-btn"
          aria-expanded={open}
          aria-label="Choose race agent lanes"
          title="Pick 2–4 race lanes"
          onClick={onToggleOpen}
          className={`inline-flex h-full items-center rounded-r-full border-l px-1.5 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer ${
            raceMode ? 'border-[var(--accent)]/35' : 'border-[var(--border-ink)]'
          }`}
        >
          <ChevronDown
            className={`h-3 w-3 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {open && (
        <div
          role="dialog"
          aria-label="Select race lanes"
          data-testid="composer-race-popover"
          className="rat-paper-sheet rat-popover-in absolute bottom-full right-0 z-30 mb-2 w-[min(276px,calc(100vw-2.5rem))] space-y-2.5 rounded-xl p-3.5 text-[12px]"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-hand text-[17px] leading-none text-[var(--ink)]">
              Parallel Race Lanes
            </span>
            <span className="font-mono-tabular text-[11px] text-[var(--muted)]">
              {raceLanes.length}/4 staged
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {RAT_CORE_LANES.map((lane) => {
              const selectedIdx = raceLanes.indexOf(lane);
              const selected = selectedIdx >= 0;
              const accent = getLaneAccent(selected ? selectedIdx : 0);
              const rt =
                runtimes.find((r) => r.name === lane) ??
                (lane === 'agy-cheap' || lane === 'agy-orch'
                  ? runtimes.find((r) => r.name === 'agy-gemini')
                  : undefined);
              return (
                <button
                  key={lane}
                  type="button"
                  data-testid={`composer-lane-${lane}`}
                  aria-pressed={selected}
                  onClick={() => onToggleRaceLane(lane)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-hand text-[14.5px] leading-snug transition-colors cursor-pointer ${
                    selected
                      ? 'border-[var(--line)] text-[var(--ink)] dark:border-[var(--border-strong)]'
                      : 'border-[var(--border-ink)] bg-[var(--bg-surface)] text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--ink)]'
                  }`}
                  style={selected ? { backgroundColor: accent.tint } : undefined}
                >
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor: selected ? accent.dot : 'var(--border-ink)',
                    }}
                  />
                  <span>
                    {lane}
                    {rt && !rt.available ? ' (offline)' : ''}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">
            Select 2–4 lanes to run in isolated git worktrees and compare verified diffs.
          </p>
        </div>
      )}
    </div>
  );
}
