import { Check, ChevronDown, SlidersHorizontal, Swords } from 'lucide-react';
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
import { HardwareLed } from './HardwareOrnaments';
import { formatShortcutLabel, onApplePlatform } from '../engine/keyboardShortcuts';
const keyLabel = (s: string) => formatShortcutLabel(s, onApplePlatform());

export type ComposerPopoverId = 'mode' | 'agent' | 'race' | null;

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
  const hasCustomModel = Boolean(activeModelOption && activeModelOption.slug !== 'default');
  const agentSummary = hasCustomModel
    ? activeModelOption!.label
    : effort !== 'medium'
      ? `${pinnedLane} · ${effort}`
      : pinnedLane;

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {/* 1. Mode selector */}
      <div className="relative">
        <button
          type="button"
          data-testid="composer-mode-select"
          aria-label="Execution mode"
          aria-haspopup="listbox"
          aria-expanded={openMenu === 'mode'}
          title="Execution mode (Shift+Tab)"
          onClick={() => onToggleMenu('mode')}
          className={`rat-inline-trigger text-[12.5px] font-semibold ${MODE_ACCENT[sessionMode]}`}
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
            className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 w-[min(204px,calc(100vw-2.5rem))] rounded-xl p-1.5"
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
                    <span className={`text-[12.5px] font-semibold leading-none ${MODE_ACCENT[m]}`}>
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

      <span aria-hidden="true" className="text-[var(--border-strong)]">
        ·
      </span>

      {/* 2. Unified Agent / Model / Effort settings popover */}
      <div className="relative">
        <button
          type="button"
          data-testid="composer-lane-select"
          aria-label="Agent, model, and effort settings"
          aria-haspopup="dialog"
          aria-expanded={openMenu === 'agent'}
          title="Choose agent, model, and reasoning effort"
          onClick={() => onToggleMenu('agent')}
          className="rat-inline-trigger max-w-[180px] text-[12.5px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink)]"
        >
          <SlidersHorizontal className="h-3 w-3 shrink-0 opacity-65" aria-hidden="true" />
          <span className="truncate">{agentSummary}</span>
          <ChevronDown
            aria-hidden="true"
            className={`h-3 w-3 shrink-0 opacity-60 transition-transform duration-150 ${
              openMenu === 'agent' ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openMenu === 'agent' && (
          <div
            role="dialog"
            aria-label="Agent and model settings"
            className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 w-[min(272px,calc(100vw-2.5rem))] space-y-3 rounded-xl p-3 text-[12px]"
          >
            {/* Lane */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--muted)]">Agent lane</div>
              <div className="flex flex-wrap gap-1">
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
                      onClick={() => onSelectLane(lane)}
                      className={`rounded-md border px-2 py-1 font-mono-tabular text-[11px] transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-semibold text-[var(--ink)]'
                          : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {lane}
                      {rt && !rt.available ? ' (off)' : ''}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Effort */}
            <div className="space-y-1.5 border-t border-[var(--hairline)] pt-2.5">
              <div className="text-[11px] font-semibold text-[var(--muted)]">Reasoning effort</div>
              <div className="flex flex-wrap gap-1">
                {RAT_CORE_EFFORTS.map((lvl) => {
                  const active = lvl === effort;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      data-testid={`composer-effort-${lvl}`}
                      onClick={() => onSelectEffort(lvl)}
                      className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-semibold text-[var(--ink)]'
                          : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {lvl}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Model override */}
            {availableModels.length > 1 && (
              <div className="space-y-1.5 border-t border-[var(--hairline)] pt-2.5">
                <div className="text-[11px] font-semibold text-[var(--muted)]">Model</div>
                <div className="max-h-[120px] space-y-0.5 overflow-y-auto">
                  {availableModels.map((opt) => {
                    const active = opt.slug === selectedModel;
                    const label = opt.slug === 'default' ? 'Default' : opt.label;
                    return (
                      <button
                        key={opt.slug}
                        type="button"
                        onClick={() => {
                          onSelectModel(opt.slug);
                          onCloseMenu();
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11.5px] transition-colors cursor-pointer ${
                          active ? 'bg-[var(--accent-subtle)] font-semibold text-[var(--ink)]' : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)]'
                        }`}
                      >
                        <span className="truncate">{label}</span>
                        {active && <Check className="h-3 w-3 shrink-0 text-[var(--accent)]" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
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
        className={`inline-flex h-8 items-center overflow-hidden rounded-[8px] transition-all ${
          raceMode ? 'owca-btn-amber' : 'rat-sticker-btn p-0'
        }`}
      >
        <button
          type="button"
          data-testid="composer-race-toggle"
          aria-pressed={raceMode}
          onClick={onToggleRaceMode}
          title={
            raceMode
              ? `Parallel race active (${raceLanes.join(' vs ')})`
              : keyLabel('Toggle parallel multi-agent race (⌘⇧R)')
          }
          className="inline-flex h-full items-center gap-1.5 pl-2.5 pr-1.5 text-[12px] font-semibold leading-none whitespace-nowrap cursor-pointer"
        >
          <Swords
            className={`h-3.5 w-3.5 ${raceMode ? 'text-[#241600]' : 'text-[var(--ink-secondary)]'}`}
            aria-hidden="true"
          />
          <span className="hidden sm:inline">
            {raceMode ? `Race ${raceLanes.length}` : 'Race'}
          </span>
        </button>
        <button
          type="button"
          data-testid="composer-race-lanes-btn"
          aria-expanded={open}
          aria-label="Choose race agent lanes"
          title="Pick 2–4 race lanes"
          onClick={onToggleOpen}
          className={`inline-flex h-full items-center border-l px-1.5 cursor-pointer ${
            raceMode
              ? 'border-[#7c4d04]/35 text-[#241600]'
              : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)]'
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
          className="rat-paper-sheet rat-popover-in absolute bottom-full right-0 z-30 mb-2 w-[min(280px,calc(100vw-2.5rem))] space-y-2.5 rounded-xl p-3.5 text-[12px]"
        >
          <div className="owca-seam-b flex items-baseline justify-between gap-2 pb-2">
            <span className="font-display text-[13px] font-bold text-[var(--ink)]">
              Race lanes
            </span>
            <span className="font-mono-tabular text-[11px] text-[var(--muted)]">
              {raceLanes.length}/4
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
                  className={`inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1 font-mono-tabular text-[11.5px] transition-all cursor-pointer ${
                    selected
                      ? 'border-[var(--accent)] font-semibold text-[var(--ink)]'
                      : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                  style={selected ? { backgroundColor: accent.tint } : undefined}
                >
                  <HardwareLed tone={selected ? 'teal' : 'off'} size="xs" />
                  <span>
                    {lane}
                    {rt && !rt.available ? ' (off)' : ''}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--muted)]">
            Run 2–4 agents in isolated git worktrees and compare verified diffs.
          </p>
        </div>
      )}
    </div>
  );
}
