import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Moon,
  Paperclip,
  Square,
  Sun,
  Swords,
  X,
} from 'lucide-react';
import {
  RAT_CORE_LANES,
  type RatCoreAgentName,
  type RuntimeStatusItem,
} from '../engine/ratCoreBridge';
import { getLaneAccent } from '../engine/raceProgress';
import { resolveComposerShortcuts } from '../engine/composerShortcuts';
import type { MessageAttachment } from '../engine/workspaceStore';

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
  companionLine: string;
  onPokeChuot: () => void;
  sheetOpen: boolean;
  onToggleSheet: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  raceMode: boolean;
  raceLanes: RatCoreAgentName[];
  runtimes: RuntimeStatusItem[];
  onToggleRaceMode: () => void;
  onToggleRaceLane: (lane: RatCoreAgentName) => void;
  activeDocLabel: string | null;
  onOpenPalette: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
}

const SLASH_HINTS = [
  { cmd: '/rat status', desc: 'Check local index and CLI status' },
  { cmd: '/rat search ', desc: 'Search attached project documents' },
  { cmd: '/rat doctor', desc: 'Run local RAT health check' },
  { cmd: '/handoff', desc: 'Compress active session context (0 quota)' },
  { cmd: '/vitals', desc: 'Inspect Claude Code & Antigravity context health' },
  { cmd: '/evolve', desc: 'Analyze run history and draft routing improvements' },
  { cmd: '/race ', desc: 'Run multi-agent race on isolated worktrees' },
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
  companionLine,
  onPokeChuot,
  sheetOpen,
  onToggleSheet,
  theme,
  onToggleTheme,
  raceMode,
  raceLanes,
  runtimes,
  onToggleRaceMode,
  onToggleRaceLane,
  activeDocLabel,
  onOpenPalette,
  textareaRef,
}: MessageComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lanePopoverRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [lanePickerOpen, setLanePickerOpen] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [selectedSlashIdx, setSelectedSlashIdx] = useState(0);

  useEffect(() => {
    if (!lanePickerOpen) return;
    function onDocClick(e: MouseEvent) {
      if (lanePopoverRef.current && !lanePopoverRef.current.contains(e.target as Node)) {
        setLanePickerOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setLanePickerOpen(false);
    }
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [lanePickerOpen]);

  // Global Esc to stop streaming immediately even if textarea lost focus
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

  // Re-open slash autocomplete whenever the user edits the slash input
  useEffect(() => {
    setSlashDismissed(false);
    setSelectedSlashIdx(0);
  }, [value]);

  const showSlashHints =
    !slashDismissed && value.startsWith('/') && !value.includes('\n') && value.length < 28;
  const matchingSlashes = showSlashHints
    ? SLASH_HINTS.filter((h) => h.cmd.toLowerCase().startsWith(value.toLowerCase()))
    : [];
  const clampedSlashIdx =
    matchingSlashes.length > 0 ? Math.min(selectedSlashIdx, matchingSlashes.length - 1) : 0;
  const activeSlashItem = matchingSlashes[clampedSlashIdx] ?? null;
  // Hide autocomplete automatically once an exact non-arg command is fully typed (e.g., "/rat status")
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
    el.style.height = `${Math.min(el.scrollHeight, 130)}px`;
  }, [value, textareaRef]);

  function applySlashSelection(cmd: string) {
    onChange(cmd);
    setSlashDismissed(true);
    textareaRef.current?.focus();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // ⌘⇧R / Ctrl+Shift+R toggles parallel --race mode directly from composer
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
      if (lanePickerOpen) {
        e.preventDefault();
        setLanePickerOpen(false);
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
      if (e.key === 'Tab' && activeSlashItem) {
        e.preventDefault();
        applySlashSelection(activeSlashItem.cmd);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && activeSlashItem) {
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

  const canSend = !isBusy && (value.trim().length > 0 || attachments.length > 0);
  const showAdaptiveActionText =
    canSend &&
    shortcutCtx.mode !== 'chat' &&
    shortcutCtx.mode !== 'idle' &&
    shortcutCtx.mode !== 'streaming';

  return (
    <div className="relative shrink-0 pt-3">
      {/* Slash command autocomplete popup with keyboard highlight */}
      {slashMenuVisible && (
        <div
          role="listbox"
          aria-label="Slash commands"
          data-testid="composer-slash-menu"
          className="rat-paper-sheet rat-popover-in absolute bottom-full left-0 right-0 z-20 mb-2 overflow-hidden rounded-2xl py-1"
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
                className={`flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-[12.5px] transition-colors cursor-pointer ${
                  active ? 'bg-[var(--accent-subtle)]/80' : 'hover:bg-[var(--bg-elevated)]'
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

      {/* Clean forest-green Chuột pill (top-left rim) & single Theme + Fold/Unfold controls (top-right rim) */}
      <div className="pointer-events-none absolute top-0 left-5 right-5 z-10 flex items-center justify-between">
        <div className="pointer-events-auto inline-flex items-center">
          <button
            type="button"
            data-testid="chuot-mascot-btn"
            onClick={onPokeChuot}
            title="Chuột"
            className="rat-chuot-tab inline-flex items-center px-3.5 py-0.5 font-hand text-[16.5px] leading-tight transition-transform hover:-translate-y-0.5 cursor-pointer"
          >
            <span>Chuột</span>
          </button>
        </div>

        <div className="pointer-events-auto inline-flex items-center gap-1.5">
          <button
            type="button"
            data-testid="theme-toggle"
            onClick={onToggleTheme}
            aria-label={
              theme === 'light'
                ? 'Switch to Lantern Evening dark theme'
                : 'Switch to Linen Paper light theme'
            }
            title={
              theme === 'light'
                ? 'Linen Paper (switch to Lantern)'
                : 'Lantern Evening (switch to Linen)'
            }
            className="rat-rim-pill inline-flex items-center gap-0.5 p-0.5"
          >
            <span
              className={`inline-flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
                theme === 'light'
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              <Sun className="h-3 w-3" />
            </span>
            <span
              className={`inline-flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
                theme === 'dark'
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              <Moon className="h-3 w-3" />
            </span>
          </button>

          <button
            type="button"
            data-testid="dock-fold-toggle"
            onClick={onToggleSheet}
            title={sheetOpen ? 'Fold workspace sheet' : 'Unfold workspace sheet'}
            className="rat-rim-pill inline-flex items-center gap-1.5 px-3 py-0.5 font-hand text-[14.5px] leading-tight"
          >
            {sheetOpen ? (
              <>
                <EyeOff className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
                <span>fold</span>
              </>
            ) : (
              <>
                <ChevronUp className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>unfold</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Main Clean Warm Paper Composer Dock */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`rat-sheet px-4 pt-6 pb-3.5 transition-colors sm:px-5 ${
          dragging ? 'border-[var(--accent)] bg-[var(--accent-subtle)]' : ''
        }`}
      >
        {/* Clean handwritten companion prompt line */}
        <div className="mb-3 pt-0.5">
          <p
            data-testid="chuot-companion-line"
            className="font-hand text-[22px] text-[var(--ink)] sm:text-[24px]"
          >
            {companionLine}
          </p>
        </div>

        {/* Pending attachments */}
        {attachments.length > 0 && (
          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-ink)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] text-[var(--ink)]"
              >
                {att.kind === 'image' && att.previewDataUrl ? (
                  <img
                    src={att.previewDataUrl}
                    alt={att.name}
                    className="h-4 w-4 rounded-full object-cover"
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
                  className="rounded-full p-0.5 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Recessed warm oat input well */}
        <div className="flex items-end gap-2 rounded-[20px] border border-[var(--border-ink)] bg-[var(--bg-elevated)]/60 px-2.5 py-2 transition-colors focus-within:border-[var(--accent)] focus-within:bg-[var(--sticker)]">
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
            title="Attach documents (PDF, MD, TXT, JSON) or images"
            aria-label="Attach files or images"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
          >
            <Paperclip className="h-4 w-4" />
          </button>

          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              raceMode
                ? `Race ${raceLanes.join(' vs ')} on isolated git worktrees…`
                : 'Ask Chuột, code task, /rat, or drop files…'
            }
            aria-label="Message composer"
            data-testid="workspace-composer-input"
            className="block max-h-[130px] min-h-[32px] w-full resize-none bg-transparent py-1 text-[14px] leading-relaxed text-[var(--ink)] placeholder:truncate placeholder:text-[var(--muted)] outline-none"
          />

          {/* Quiet inline Race mode toggle + lane picker (borderless when idle, subtle sage chip when armed) */}
          <div ref={lanePopoverRef} className="relative flex shrink-0 items-center">
            <div
              className={`inline-flex h-8 items-center rounded-full transition-colors ${
                raceMode
                  ? 'border border-[var(--accent)]/55 bg-[var(--accent-subtle)] text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)]'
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
                    : 'Toggle parallel multi-agent --race mode'
                }
                className="inline-flex h-full items-center gap-1 rounded-l-full pl-2.5 pr-1 font-mono-tabular text-[11px] font-medium whitespace-nowrap cursor-pointer"
              >
                <Swords
                  className={`h-3.5 w-3.5 ${raceMode ? 'text-[var(--accent)]' : ''}`}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">
                  {raceMode ? `race ${raceLanes.length}` : 'race'}
                </span>
              </button>
              <button
                type="button"
                data-testid="composer-race-lanes-btn"
                aria-expanded={lanePickerOpen}
                aria-label="Choose race agent lanes"
                title="Pick 2–4 race lanes"
                onClick={() => setLanePickerOpen((v) => !v)}
                className={`inline-flex h-full items-center rounded-r-full px-1.5 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer ${
                  raceMode ? 'border-l border-[var(--accent)]/30' : ''
                }`}
              >
                <ChevronDown className="h-3 w-3" />
              </button>
            </div>

            {lanePickerOpen && (
              <div
                role="dialog"
                aria-label="Select race lanes"
                data-testid="composer-race-popover"
                className="rat-paper-sheet rat-popover-in absolute bottom-full right-0 z-30 mb-2 w-[260px] space-y-2 rounded-2xl p-3 text-[12px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-hand text-[16px] text-[var(--ink)]">
                    Parallel Race Lanes
                  </span>
                  <span className="font-mono-tabular text-[10.5px] text-[var(--muted)]">
                    {raceLanes.length}/4 staged
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {RAT_CORE_LANES.map((lane) => {
                    const selectedIdx = raceLanes.indexOf(lane);
                    const selected = selectedIdx >= 0;
                    const accent = getLaneAccent(selected ? selectedIdx : 0);
                    const rt = runtimes.find(
                      (r) => r.name === (lane === 'agy-cheap' ? 'agy-gemini' : lane)
                    );
                    return (
                      <button
                        key={lane}
                        type="button"
                        data-testid={`composer-lane-${lane}`}
                        aria-pressed={selected}
                        onClick={() => onToggleRaceLane(lane)}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono-tabular text-[11px] transition-colors cursor-pointer ${
                          selected
                            ? 'border-[var(--line)] font-medium text-[var(--ink)]'
                            : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--muted)] hover:border-[var(--border-ink)] hover:text-[var(--ink)]'
                        }`}
                        style={selected ? { backgroundColor: accent.tint } : undefined}
                      >
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 rounded-full border border-[var(--line)]/60"
                          style={{ backgroundColor: selected ? accent.dot : 'transparent' }}
                        />
                        <span>
                          {lane}
                          {rt && !rt.available ? ' (off)' : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-[var(--muted)]">
                  Pick 2–4 lanes to run on isolated git worktrees and verify automatically.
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
              className="rat-hand-btn h-8 shrink-0 px-3 text-[12px] font-medium whitespace-nowrap hover:border-[var(--danger)] hover:text-[var(--danger)]"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>Stop</span>
              <kbd className="font-mono-tabular text-[10px] opacity-65">Esc</kbd>
            </button>
          ) : (
            <button
              type="button"
              data-testid="composer-send-btn"
              disabled={!canSend}
              onClick={onSubmit}
              aria-label={`${shortcutCtx.primaryActionLabel} (${shortcutCtx.primaryShortcut})`}
              title={`${shortcutCtx.primaryActionLabel} (${shortcutCtx.primaryShortcut})`}
              className={`group inline-flex h-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs transition-all duration-150 hover:bg-[var(--accent-hover)] active:scale-95 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap ${
                showAdaptiveActionText ? 'gap-1.5 px-3 text-[12px] font-medium' : 'w-8 hover:scale-105 disabled:hover:scale-100'
              }`}
            >
              {showAdaptiveActionText ? (
                <>
                  <span>{shortcutCtx.primaryActionLabel}</span>
                  <kbd className="font-mono-tabular text-[10.5px] opacity-80">
                    {shortcutCtx.primaryShortcut}
                  </kbd>
                </>
              ) : (
                <ArrowUp className="h-4 w-4 transition-transform duration-150 group-hover:-translate-y-0.5" />
              )}
            </button>
          )}
        </div>

        {/* Quiet adaptive keyboard shortcut footer */}
        <div className="mt-2.5 flex items-center justify-between gap-3 px-1 text-[11.5px] text-[var(--muted)]">
          <div
            data-testid="composer-shortcut-hints"
            data-context-mode={shortcutCtx.mode}
            className="flex min-w-0 items-center gap-x-2 overflow-hidden whitespace-nowrap"
          >
            {routeHint && shortcutCtx.mode !== 'idle' && (
              <>
                <span className="truncate font-mono-tabular font-medium text-[var(--accent)]">
                  → {routeHint}
                </span>
                <span aria-hidden="true" className="opacity-35">
                  ·
                </span>
              </>
            )}
            <span className="flex min-w-0 items-center gap-x-2 truncate">
              {shortcutCtx.hints.map((hint, idx) => (
                <span key={`${hint.keys}-${hint.label}`} className="inline-flex shrink-0 items-center gap-1">
                  {idx > 0 && (
                    <span aria-hidden="true" className="mr-1 opacity-35">
                      ·
                    </span>
                  )}
                  <kbd className="font-mono-tabular text-[10.5px] text-[var(--ink-secondary)]">
                    {hint.keys}
                  </kbd>
                  <span>{hint.label}</span>
                </span>
              ))}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {activeDocLabel && (
              <span className="hidden max-w-[180px] truncate text-[11px] text-[var(--ink-secondary)] sm:inline-block">
                {activeDocLabel}
              </span>
            )}
            <button
              type="button"
              data-testid="palette-trigger-dock"
              onClick={onOpenPalette}
              title="Open live command palette (⌘K)"
              className="rounded-full px-1.5 py-0.5 font-mono-tabular text-[11.5px] text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer whitespace-nowrap"
            >
              ⌘K
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
