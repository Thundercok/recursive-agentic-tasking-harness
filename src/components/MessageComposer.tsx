import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, FileText, Image as ImageIcon, Paperclip, Square, X } from 'lucide-react';
import type {
  AgentPCoreAgentName,
  AgentPCoreLaneSelection,
  AgentPCoreModelOption,
  RuntimeStatusItem,
} from '../engine/agentPCoreBridge';
import { resolveComposerShortcuts } from '../engine/composerShortcuts';
import { formatAskComposerPlaceholder, type YouDecideAsk } from '../engine/youDecide';
import type { MessageAttachment } from '../engine/workspaceStore';
import type { AgentPCoreEffortLevel, AgentPCoreSessionMode } from '../hooks/useAgentPCore';
import type { ExternalToolSlashCommand } from '../tools/registry';
import {
  ComposerLeftPopovers,
  ComposerRaceControl,
  type ComposerPopoverId,
} from './ComposerToolbarPopovers';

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
  sessionMode: AgentPCoreSessionMode;
  onChangeMode: (mode: AgentPCoreSessionMode) => void;
  onCycleMode: () => void;
  pinnedLane: AgentPCoreLaneSelection;
  onSelectLane: (lane: AgentPCoreLaneSelection) => void;
  selectedModel: string;
  availableModels: AgentPCoreModelOption[];
  onSelectModel: (model: string) => void;
  effort: AgentPCoreEffortLevel;
  onSelectEffort: (effort: AgentPCoreEffortLevel) => void;
  raceMode: boolean;
  raceLanes: AgentPCoreAgentName[];
  runtimes: RuntimeStatusItem[];
  onToggleRaceMode: () => void;
  onToggleRaceLane: (lane: AgentPCoreAgentName) => void;
  toolSlashHints: ExternalToolSlashCommand[];
  onOpenPalette: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  variant?: 'companion' | 'docked';
  pendingAsk?: YouDecideAsk | null;
  onPickAskOption?: (optionText: string) => void;
  bypassDietNextTurn?: boolean;
  dietPaused?: boolean;
  onToggleBypassDiet?: () => void;
  onResumeDiet?: () => void;
}

const CORE_SLASH_HINTS: ExternalToolSlashCommand[] = [
  { cmd: '/build ', desc: 'Switch to build mode (read/write execution)' },
  { cmd: '/plan ', desc: 'Switch to read-only plan mode' },
  { cmd: '/architect ', desc: 'Switch to read-only system design mode' },
  { cmd: '/ask ', desc: 'Switch to read-only Q&A mode' },
  { cmd: '/raw ', desc: 'Bypass token diet for this single turn' },
  { cmd: '/race ', desc: 'Run multi-agent race on isolated worktrees' },
  { cmd: '/trim', desc: 'Drop hidden tool sludge in-place (0 quota)' },
  { cmd: '/handoff', desc: 'Compress active session context (0 quota)' },
  { cmd: '/vitals', desc: 'Open Health & Quotas drawer' },
  { cmd: '/history', desc: 'Open Run History & Diff ledger' },
  { cmd: '/evolve', desc: 'Open Evolve diagnostics & proposals' },
  { cmd: '/p status', desc: 'Check local workspace & CLI status' },
  { cmd: '/p help', desc: 'Show full Agent-P command guide' },
];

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
  pendingAsk = null,
  onPickAskOption,
  bypassDietNextTurn = false,
  dietPaused = false,
  onToggleBypassDiet,
  onResumeDiet,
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

  // 1-key instant reply when a "You Decide" box has numbered options and composer buffer is empty
  useEffect(() => {
    if (!pendingAsk || pendingAsk.options.length === 0 || !onPickAskOption) return;
    if (isBusy || value !== '' || openMenu !== null) return;

    function onGlobalDigit(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (!/^[1-9]$/.test(e.key)) return;
      const idx = Number(e.key) - 1;
      if (!pendingAsk || idx < 0 || idx >= pendingAsk.options.length) return;

      const target = e.target as HTMLElement | null;
      const isComposerTextarea = target === textareaRef.current;
      if (isComposerTextarea) return; // handled by textarea onKeyDown directly
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;

      e.preventDefault();
      onPickAskOption?.(pendingAsk.options[idx]);
    }

    window.addEventListener('keydown', onGlobalDigit);
    return () => window.removeEventListener('keydown', onGlobalDigit);
  }, [isBusy, onPickAskOption, openMenu, pendingAsk, textareaRef, value]);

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
    if (e.key === 'Tab' && e.shiftKey && !slashMenuVisible) {
      e.preventDefault();
      onCycleMode();
      return;
    }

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

    if (
      !isBusy &&
      value === '' &&
      pendingAsk &&
      pendingAsk.options.length > 0 &&
      onPickAskOption &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      /^[1-9]$/.test(e.key)
    ) {
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < pendingAsk.options.length) {
        e.preventDefault();
        onPickAskOption(pendingAsk.options[idx]);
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
            className="agent-p-paper-sheet agent-p-popover-in absolute bottom-full left-4 right-4 z-30 mx-auto mb-2 max-w-[820px] overflow-hidden rounded-xl py-1"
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
          data-dragging={dragging ? 'true' : undefined}
          className="agent-p-composer-well"
        >
          {/* Diet bypass / paused strip */}
          {(bypassDietNextTurn || dietPaused) && (
            <div
              data-testid="composer-diet-bypass-banner"
              className="flex items-center justify-between gap-2 border-b border-dashed border-[var(--warn)]/45 bg-[var(--warn)]/10 px-3.5 py-1 text-[11.5px] text-[var(--warn)]"
            >
              <span className="truncate font-mono-tabular">
                {bypassDietNextTurn
                  ? 'bypassing diet · next turn sends full raw context'
                  : 'token diet paused for this session'}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (bypassDietNextTurn && onToggleBypassDiet) {
                    onToggleBypassDiet();
                  } else if (dietPaused && onResumeDiet) {
                    onResumeDiet();
                  }
                }}
                className="shrink-0 font-hand text-[14px] leading-none underline underline-offset-2 hover:opacity-80 cursor-pointer"
              >
                Resume auto
              </button>
            </div>
          )}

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
                  : formatAskComposerPlaceholder(pendingAsk) ??
                    `Ask, code in ${sessionMode} mode, or type / for commands…`
              }
              aria-label="Message composer"
              data-testid="workspace-composer-input"
              className="block max-h-[150px] min-h-[28px] w-full resize-none bg-transparent text-[14px] leading-relaxed text-[var(--ink)] placeholder:truncate placeholder:text-[var(--muted)] outline-none"
            />
          </div>

          {/* Tight Inked Stationery Control Rail + Die-Cut Actions */}
          <div
            ref={toolbarRef}
            className="agent-p-composer-rail flex items-center justify-between gap-2 px-3 py-2"
          >
            <ComposerLeftPopovers
              openMenu={openMenu}
              onToggleMenu={(id) => setOpenMenu((m) => (m === id ? null : id))}
              onCloseMenu={() => setOpenMenu(null)}
              sessionMode={sessionMode}
              onChangeMode={onChangeMode}
              pinnedLane={pinnedLane}
              onSelectLane={onSelectLane}
              selectedModel={selectedModel}
              availableModels={availableModels}
              onSelectModel={onSelectModel}
              effort={effort}
              onSelectEffort={onSelectEffort}
              runtimes={runtimes}
            />

            {/* Right: Attach + Inked Race Sticker + Inked Send/Stop Sticker */}
            <div className="flex shrink-0 items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.md,.txt,.json,.csv,.ts,.tsx,.js,.jsx,.py,.rs,.go,.log,image/png,image/jpeg,image/webp,image/gif"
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
                title="Attach code, logs, documents, or images"
                aria-label="Attach files or images"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer sm:h-8 sm:w-8"
              >
                <Paperclip className="h-4 w-4" />
              </button>

              {onToggleBypassDiet && (
                <button
                  type="button"
                  data-testid="composer-raw-bypass-btn"
                  aria-pressed={bypassDietNextTurn}
                  onClick={onToggleBypassDiet}
                  title={
                    bypassDietNextTurn
                      ? 'Raw turn armed (click to re-enable automatic token diet)'
                      : 'Send next turn raw without token diet compression'
                  }
                  className={`inline-flex h-8 items-center rounded-md border px-2 font-mono-tabular text-[11px] transition-colors cursor-pointer ${
                    bypassDietNextTurn
                      ? 'border-[var(--warn)] bg-[var(--warn)]/15 font-medium text-[var(--warn)]'
                      : 'border-transparent text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)]'
                  }`}
                >
                  Raw
                </button>
              )}

              <ComposerRaceControl
                open={openMenu === 'race'}
                onToggleOpen={() => setOpenMenu((m) => (m === 'race' ? null : 'race'))}
                raceMode={raceMode}
                raceLanes={raceLanes}
                runtimes={runtimes}
                onToggleRaceMode={onToggleRaceMode}
                onToggleRaceLane={onToggleRaceLane}
              />

              {isStreaming ? (
                <button
                  type="button"
                  data-testid="composer-stop-btn"
                  onClick={onStopStreaming}
                  aria-label="Stop generation (Esc)"
                  title="Stop generation (Esc)"
                  className="agent-p-hand-btn agent-p-hand-btn-danger h-9 px-3 sm:h-8"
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
                  className={`agent-p-hand-btn agent-p-hand-btn-primary h-9 sm:h-8 disabled:opacity-45 disabled:cursor-not-allowed ${
                    showAdaptiveActionText ? 'items-baseline px-3' : 'w-9 p-0 sm:w-8'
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

        {/* Quiet adaptive keyboard shortcut footer */}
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
