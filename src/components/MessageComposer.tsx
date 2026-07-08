import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  FileText,
  Image as ImageIcon,
  Paperclip,
  Square,
  Swords,
  X,
} from 'lucide-react';
import {
  RAT_CORE_LANES,
  type RatCoreAgentName,
  type RatCoreLaneSelection,
  type RatCoreModelOption,
  type RuntimeStatusItem,
} from '../engine/ratCoreBridge';
import { getLaneAccent } from '../engine/raceProgress';
import { resolveComposerShortcuts } from '../engine/composerShortcuts';
import type { MessageAttachment } from '../engine/workspaceStore';
import {
  RAT_CORE_EFFORTS,
  RAT_CORE_MODES,
  type RatCoreEffortLevel,
  type RatCoreSessionMode,
} from '../hooks/useRatCore';
import type { ExternalToolSlashCommand } from '../tools/registry';

interface MessageComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStopStreaming: () => void;
  isBusy: boolean;
  isStreaming: boolean;
  attachments: MessageAttachment[];
  onAttachFiles: (files: FileList) => void;
  onRemoveAttachment: (id: string) => void;
  routeHint: string | null;
  sessionMode: RatCoreSessionMode;
  onChangeMode: (mode: RatCoreSessionMode) => void;
  onCycleMode: () => void;
  pinnedLane: RatCoreLaneSelection;
  onSelectLane: (lane: RatCoreLaneSelection) => void;
  selectedModel: string;
  availableModels: RatCoreModelOption[];
  onSelectModel: (model: string) => void;
  effort: RatCoreEffortLevel;
  onSelectEffort: (effort: RatCoreEffortLevel) => void;
  raceMode: boolean;
  raceLanes: RatCoreAgentName[];
  runtimes: RuntimeStatusItem[];
  onToggleRaceMode: () => void;
  onToggleRaceLane: (lane: RatCoreAgentName) => void;
  toolSlashHints: ExternalToolSlashCommand[];
  onOpenPalette: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  variant?: 'companion' | 'docked';
}

type ComposerPopoverId = 'mode' | 'lane' | 'model' | 'effort' | 'race' | null;

const CORE_SLASH_HINTS: ExternalToolSlashCommand[] = [
  { cmd: '/build ', desc: 'Switch to build mode (read/write execution)' },
  { cmd: '/plan ', desc: 'Switch to read-only plan mode' },
  { cmd: '/architect ', desc: 'Switch to read-only system design mode' },
  { cmd: '/ask ', desc: 'Switch to read-only Q&A mode' },
  { cmd: '/race ', desc: 'Run multi-agent race on isolated worktrees' },
  { cmd: '/trim', desc: 'Drop hidden tool sludge in-place (0 quota)' },
  { cmd: '/handoff', desc: 'Compress active session context (0 quota)' },
  { cmd: '/vitals', desc: 'Open Health & Quotas drawer' },
  { cmd: '/history', desc: 'Open Run History & Diff ledger' },
  { cmd: '/evolve', desc: 'Open Evolve diagnostics & proposals' },
  { cmd: '/rat status', desc: 'Check local workspace & CLI status' },
  { cmd: '/rat help', desc: 'Show full RAT command guide' },
];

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

export function MessageComposer({
  value,
  onChange,
  onSubmit,
  onStopStreaming,
  isBusy,
  isStreaming,
  attachments,
  onAttachFiles,
  onRemoveAttachment,
  routeHint,
  sessionMode,
  onChangeMode,
  onCycleMode,
  pinnedLane,
  onSelectLane,
  selectedModel,
  availableModels,
  onSelectModel,
  effort,
  onSelectEffort,
  raceMode,
  raceLanes,
  runtimes,
  onToggleRaceMode,
  onToggleRaceLane,
  toolSlashHints,
  onOpenPalette,
  textareaRef,
  variant = 'docked',
}: MessageComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [openMenu, setOpenMenu] = useState<ComposerPopoverId>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [selectedSlashIdx, setSelectedSlashIdx] = useState(0);

  const allSlashHints = useMemo(() => {
    const seen = new Set<string>();
    const combined: ExternalToolSlashCommand[] = [];
    for (const item of [...CORE_SLASH_HINTS, ...toolSlashHints]) {
      const key = item.cmd.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(item);
      }
    }
    return combined;
  }, [toolSlashHints]);

  useEffect(() => {
    if (!openMenu) return;
    function onDocClick(e: MouseEvent) {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpenMenu(null);
    }
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  useEffect(() => {
    if (!isStreaming) return;
    function onStreamEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onStopStreaming();
      }
    }
    window.addEventListener('keydown', onStreamEsc);
    return () => window.removeEventListener('keydown', onStreamEsc);
  }, [isStreaming, onStopStreaming]);

  useEffect(() => {
    setSlashDismissed(false);
    setSelectedSlashIdx(0);
  }, [value]);

  const showSlashHints =
    !slashDismissed && value.startsWith('/') && !value.includes('\n') && value.length < 30;
  const matchingSlashes = showSlashHints
    ? allSlashHints.filter((h) => h.cmd.toLowerCase().startsWith(value.toLowerCase()))
    : [];
  const clampedSlashIdx =
    matchingSlashes.length > 0 ? Math.min(selectedSlashIdx, matchingSlashes.length - 1) : 0;
  const activeSlashItem = matchingSlashes[clampedSlashIdx] ?? null;
  const exactCompleteCommand =
    activeSlashItem != null &&
    !activeSlashItem.cmd.endsWith(' ') &&
    value.trim().toLowerCase() === activeSlashItem.cmd.trim().toLowerCase();
  const slashMenuVisible = matchingSlashes.length > 0 && !exactCompleteCommand;

  const shortcutCtx = resolveComposerShortcuts({
    value,
    isStreaming,
    raceMode,
    raceLaneCount: raceLanes.length,
    attachmentCount: attachments.length,
    slashMenuOpen: slashMenuVisible,
    selectedSlashTakesArg: Boolean(activeSlashItem?.cmd.endsWith(' ')),
  });

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [value, textareaRef]);

  function applySlashSelection(cmd: string) {
    onChange(cmd);
    setSlashDismissed(true);
    textareaRef.current?.focus();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Shift+Tab cycles rat_core execution mode (build -> plan -> architect -> ask)
    if (e.key === 'Tab' && e.shiftKey && !slashMenuVisible) {
      e.preventDefault();
      onCycleMode();
      return;
    }

    // ⌘⇧R / Ctrl+Shift+R toggles parallel --race mode
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      onToggleRaceMode();
      return;
    }

    if (e.key === 'Escape') {
      if (isStreaming) {
        e.preventDefault();
        onStopStreaming();
        return;
      }
      if (slashMenuVisible) {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
      if (openMenu) {
        e.preventDefault();
        setOpenMenu(null);
        return;
      }
      if (value.length > 0) {
        e.preventDefault();
        onChange('');
        return;
      }
      if (raceMode) {
        e.preventDefault();
        onToggleRaceMode();
        return;
      }
      return;
    }

    if (slashMenuVisible && matchingSlashes.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedSlashIdx((prev) => (prev + 1) % matchingSlashes.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedSlashIdx((prev) => (prev - 1 + matchingSlashes.length) % matchingSlashes.length);
        return;
      }
      if ((e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) && activeSlashItem) {
        e.preventDefault();
        applySlashSelection(activeSlashItem.cmd);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isBusy && (value.trim() || attachments.length > 0)) {
        onSubmit();
      }
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onAttachFiles(e.dataTransfer.files);
    }
  }

  const activeModelOption = availableModels.find((m) => m.slug === selectedModel);
  const activeModelLabel =
    !activeModelOption || activeModelOption.slug === 'default'
      ? 'default model'
      : activeModelOption.label;

  const canSend = !isBusy && (value.trim().length > 0 || attachments.length > 0);
  const showAdaptiveActionText =
    canSend &&
    shortcutCtx.mode !== 'chat' &&
    shortcutCtx.mode !== 'idle' &&
    shortcutCtx.mode !== 'streaming';

  return (
    <div
      className={`relative shrink-0 ${
        variant === 'docked'
          ? 'border-t border-dashed border-[var(--border-ink)]/65 bg-[var(--bg-canvas)]/88 px-4 pt-3 pb-3 sm:px-6'
          : ''
      }`}
    >
      <div className={variant === 'docked' ? 'mx-auto w-full max-w-[820px]' : 'w-full'}>
        {/* Slash command autocomplete popup */}
        {slashMenuVisible && (
          <div
            role="listbox"
            aria-label="Slash commands"
            data-testid="composer-slash-menu"
            className="rat-paper-sheet rat-popover-in absolute bottom-full left-4 right-4 z-30 mx-auto mb-2 max-w-[820px] overflow-hidden rounded-xl py-1"
          >
            {matchingSlashes.map((item, idx) => {
              const active = idx === clampedSlashIdx;
              return (
                <button
                  key={item.cmd}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setSelectedSlashIdx(idx)}
                  onClick={() => applySlashSelection(item.cmd)}
                  className={`flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-[12.5px] transition-colors cursor-pointer ${
                    active ? 'bg-[var(--accent-subtle)]' : 'hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <span className="font-mono-tabular font-medium text-[var(--accent)]">
                    {item.cmd}
                  </span>
                  <span className="truncate text-[var(--muted)]">{item.desc}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Cohesive handcrafted stationery composer well */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`rat-composer-well ${
            dragging ? '!border-[var(--accent)] !bg-[var(--accent-subtle)]' : ''
          }`}
        >
          {/* Pending attachments */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-dashed border-[var(--border-ink)]/60 px-3.5 pt-2.5 pb-2">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-ink)] bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink)]"
                >
                  {att.kind === 'image' && att.previewDataUrl ? (
                    <img
                      src={att.previewDataUrl}
                      alt={att.name}
                      className="h-4 w-4 rounded object-cover"
                    />
                  ) : att.kind === 'image' ? (
                    <ImageIcon className="h-3.5 w-3.5 text-[var(--muted)]" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                  )}
                  <span className="max-w-[160px] truncate">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.id)}
                    aria-label={`Remove ${att.name}`}
                    className="rounded p-0.5 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Prompt textarea */}
          <div className="px-4 pt-3 pb-2">
            <textarea
              ref={textareaRef}
              rows={variant === 'companion' ? 2 : 1}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                raceMode
                  ? `Race ${raceLanes.join(' vs ')} on isolated git worktrees…`
                  : `Ask, code in ${sessionMode} mode, or type / for commands…`
              }
              aria-label="Message composer"
              data-testid="workspace-composer-input"
              className="block max-h-[150px] min-h-[28px] w-full resize-none bg-transparent text-[14px] leading-relaxed text-[var(--ink)] placeholder:truncate placeholder:text-[var(--muted)] outline-none"
            />
          </div>

          {/* Tight Inked Stationery Control Rail + Die-Cut Actions */}
          <div
            ref={toolbarRef}
            className="rat-composer-rail flex items-center justify-between gap-2 px-3 py-2"
          >
            {/* Left: Content-hugging custom inline popovers in Patrick Hand */}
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
                  onClick={() => setOpenMenu((m) => (m === 'mode' ? null : 'mode'))}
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
                    className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 w-[196px] rounded-xl p-1.5"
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
                            setOpenMenu(null);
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
                  onClick={() => setOpenMenu((m) => (m === 'lane' ? null : 'lane'))}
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
                    className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 w-[190px] rounded-xl p-1.5"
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
                            setOpenMenu(null);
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
                              <span className="font-hand text-[12.5px] text-[var(--muted)]">
                                offline
                              </span>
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
                      onClick={() => setOpenMenu((m) => (m === 'model' ? null : 'model'))}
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
                        className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 max-h-[240px] w-[224px] overflow-y-auto rounded-xl p-1.5"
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
                                setOpenMenu(null);
                              }}
                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[var(--accent-subtle)]'
                                  : 'hover:bg-[var(--bg-elevated)]'
                              }`}
                            >
                              <span className="truncate font-hand text-[15px] leading-none text-[var(--ink)]">
                                {label}
                              </span>
                              {active && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                              )}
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
                  onClick={() => setOpenMenu((m) => (m === 'effort' ? null : 'effort'))}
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
                    className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 z-30 mb-2 w-[176px] rounded-xl p-1.5"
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
                            setOpenMenu(null);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                            active ? 'bg-[var(--accent-subtle)]' : 'hover:bg-[var(--bg-elevated)]'
                          }`}
                        >
                          <div className="flex items-baseline gap-2">
                            <span className="font-hand text-[15.5px] leading-none text-[var(--ink)]">
                              {lvl}
                            </span>
                            <span className="text-[11px] text-[var(--muted)]">
                              {EFFORT_DESC[lvl]}
                            </span>
                          </div>
                          {active && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Right: Attach + Inked Race Sticker + Inked Send/Stop Sticker */}
            <div className="flex shrink-0 items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.md,.txt,.json,.csv,image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    onAttachFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />

              <button
                type="button"
                data-testid="composer-attach-btn"
                onClick={() => fileInputRef.current?.click()}
                title="Attach files or images"
                aria-label="Attach files or images"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
              >
                <Paperclip className="h-4 w-4" />
              </button>

              {/* Inked parallel --race sticker pill & lane picker */}
              <div className="relative flex items-center">
                <div
                  className={`inline-flex h-8 items-center rounded-full border-[1.5px] transition-colors ${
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
                          race{' '}
                          <span className="font-mono-tabular text-[11.5px]">{raceLanes.length}</span>
                        </>
                      ) : (
                        'race'
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="composer-race-lanes-btn"
                    aria-expanded={openMenu === 'race'}
                    aria-label="Choose race agent lanes"
                    title="Pick 2–4 race lanes"
                    onClick={() => setOpenMenu((m) => (m === 'race' ? null : 'race'))}
                    className={`inline-flex h-full items-center rounded-r-full border-l px-1.5 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer ${
                      raceMode ? 'border-[var(--accent)]/35' : 'border-[var(--border-ink)]'
                    }`}
                  >
                    <ChevronDown
                      className={`h-3 w-3 transition-transform duration-150 ${
                        openMenu === 'race' ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                </div>

                {openMenu === 'race' && (
                  <div
                    role="dialog"
                    aria-label="Select race lanes"
                    data-testid="composer-race-popover"
                    className="rat-paper-sheet rat-popover-in absolute bottom-full right-0 z-30 mb-2 w-[276px] space-y-2.5 rounded-xl p-3.5 text-[12px]"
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

              {isStreaming ? (
                <button
                  type="button"
                  data-testid="composer-stop-btn"
                  onClick={onStopStreaming}
                  aria-label="Stop generation (Esc)"
                  title="Stop generation (Esc)"
                  className="rat-hand-btn h-8 border-[var(--danger)] bg-[var(--danger-subtle)] px-3 text-[var(--danger)] hover:!bg-[var(--danger)] hover:!text-white"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span className="font-hand text-[15px] leading-normal">Stop</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="composer-send-btn"
                  disabled={!canSend}
                  onClick={onSubmit}
                  aria-label={`${shortcutCtx.primaryActionLabel} (${shortcutCtx.primaryShortcut})`}
                  title={`${shortcutCtx.primaryActionLabel} (${shortcutCtx.primaryShortcut})`}
                  className={`rat-hand-btn rat-hand-btn-primary h-8 disabled:opacity-45 disabled:cursor-not-allowed ${
                    showAdaptiveActionText ? 'items-baseline px-3' : 'w-8 p-0'
                  }`}
                >
                  {showAdaptiveActionText ? (
                    <>
                      <span className="font-hand text-[15px] leading-normal">
                        {shortcutCtx.primaryActionLabel}
                      </span>
                      <kbd className="font-mono-tabular text-[11px] leading-normal opacity-85">
                        {shortcutCtx.primaryShortcut}
                      </kbd>
                    </>
                  ) : (
                    <ArrowUp className="h-4 w-4" />
                  )}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Quiet adaptive keyboard shortcut footer (strict shared baseline between mono keys & Patrick Hand labels) */}
        <div className="mt-2.5 flex items-baseline justify-between gap-3 px-1 text-[var(--muted)]">
          <div
            data-testid="composer-shortcut-hints"
            data-context-mode={shortcutCtx.mode}
            className="flex min-w-0 items-baseline gap-x-2.5 overflow-hidden whitespace-nowrap"
          >
            {routeHint && shortcutCtx.mode !== 'idle' && (
              <>
                <span className="truncate font-hand text-[14.5px] leading-normal text-[var(--accent)]">
                  → {routeHint}
                </span>
                <span aria-hidden="true" className="text-[12px] leading-normal opacity-45">
                  ·
                </span>
              </>
            )}
            <span className="flex min-w-0 items-baseline gap-x-2.5 truncate">
              {shortcutCtx.hints.map((hint, idx) => (
                <span
                  key={`${hint.keys}-${hint.label}`}
                  className="inline-flex shrink-0 items-baseline gap-1.5"
                >
                  {idx > 0 && (
                    <span aria-hidden="true" className="mr-0.5 text-[12px] leading-normal opacity-40">
                      ·
                    </span>
                  )}
                  <kbd className="font-mono-tabular text-[11px] leading-normal text-[var(--ink-secondary)]">
                    {hint.keys}
                  </kbd>
                  <span className="font-hand text-[14.5px] leading-normal">{hint.label}</span>
                </span>
              ))}
            </span>
          </div>

          <button
            type="button"
            data-testid="palette-trigger-dock"
            onClick={onOpenPalette}
            title="Open command palette (⌘K)"
            className="inline-flex shrink-0 items-baseline gap-1.5 rounded-lg px-2 py-0.5 text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer whitespace-nowrap"
          >
            <kbd className="font-mono-tabular text-[11px] leading-normal text-[var(--ink-secondary)]">
              ⌘K
            </kbd>
            <span className="font-hand text-[14.5px] leading-normal">jump</span>
          </button>
        </div>
      </div>
    </div>
  );
}
