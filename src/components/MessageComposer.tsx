import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronUp,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Moon,
  Paperclip,
  Square,
  Sun,
  X,
} from 'lucide-react';
import type { MessageAttachment } from '../engine/workspaceStore';
import { ChuotMark, type ChuotMood } from './ChuotMark';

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
  chuotMood: ChuotMood;
  onPokeChuot: () => void;
  sheetOpen: boolean;
  onToggleSheet: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  activeDocLabel: string | null;
  onOpenShortcuts: () => void;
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
  chuotMood,
  onPokeChuot,
  sheetOpen,
  onToggleSheet,
  theme,
  onToggleTheme,
  activeDocLabel,
  onOpenShortcuts,
  textareaRef,
}: MessageComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [wiggleKey, setWiggleKey] = useState(0);

  const showSlashHints = value.startsWith('/') && !value.includes('\n') && value.length < 28;
  const matchingSlashes = showSlashHints
    ? SLASH_HINTS.filter((h) => h.cmd.toLowerCase().startsWith(value.toLowerCase()))
    : [];

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 130)}px`;
  }, [value, textareaRef]);

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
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

  return (
    <div className={`relative shrink-0 pt-3 ${!sheetOpen ? 'rat-dock-float' : ''}`}>
      {/* Slash command autocomplete popup */}
      {matchingSlashes.length > 0 && (
        <div
          role="listbox"
          aria-label="Slash commands"
          className="rat-paper-sheet absolute bottom-full left-0 right-0 z-20 mb-2 overflow-hidden rounded-2xl"
        >
          {matchingSlashes.map((item) => (
            <button
              key={item.cmd}
              type="button"
              onClick={() => {
                onChange(item.cmd);
                textareaRef.current?.focus();
              }}
              className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-[12.5px] transition-colors hover:bg-[var(--bg-elevated)] cursor-pointer"
            >
              <span className="font-mono-tabular font-medium text-[var(--accent)]">
                {item.cmd}
              </span>
              <span className="truncate text-[var(--muted)]">{item.desc}</span>
            </button>
          ))}
        </div>
      )}

      {/* Perched Chuột face + sage Chuột tab (top-left rim) & clean fold/unfold pill (top-right rim) */}
      <div className="pointer-events-none absolute top-0 left-5 right-5 z-10 flex items-center justify-between">
        <div className="pointer-events-auto inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setWiggleKey((k) => k + 1);
              onPokeChuot();
            }}
            aria-label="Poke Chuột"
            title="Poke Chuột"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-surface)] shadow-[0_0_0_3px_var(--bg-surface)] transition-transform hover:scale-105 cursor-pointer"
          >
            <span
              key={wiggleKey}
              className={
                isBusy
                  ? 'chuot-working inline-block'
                  : wiggleKey > 0
                    ? 'chuot-wiggle inline-block'
                    : 'chuot-float inline-block'
              }
            >
              <ChuotMark mood={isBusy ? 'working' : chuotMood} className="h-7 w-7" />
            </span>
          </button>

          <button
            type="button"
            data-testid="chuot-mascot-btn"
            onClick={() => {
              setWiggleKey((k) => k + 1);
              onPokeChuot();
            }}
            title="Say hi to Chuột"
            className="rat-chuot-tab inline-flex items-center px-3.5 py-0.5 font-hand text-[16.5px] leading-tight transition-transform hover:-translate-y-0.5 cursor-pointer"
          >
            <span>Chuột</span>
          </button>
        </div>

        <div className="pointer-events-auto inline-flex items-center gap-1.5">
          {!sheetOpen && (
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
          )}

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
        {/* Expressive handwritten Chuột companion greeting + delicate inline 2-sparkle accent */}
        <div className="mb-3 flex items-center gap-2 pt-0.5">
          <p
            data-testid="chuot-companion-line"
            className="font-hand text-[22px] text-[var(--ink)] sm:text-[24px]"
          >
            {companionLine}
          </p>
          <svg
            width="20"
            height="16"
            viewBox="0 0 20 16"
            fill="none"
            aria-hidden="true"
            className="shrink-0 overflow-visible"
          >
            <path
              d="M6.5 2 L7.6 5.4 L11 6.5 L7.6 7.6 L6.5 11 L5.4 7.6 L2 6.5 L5.4 5.4 Z"
              fill="var(--blush)"
              className="rat-sparkle-a"
            />
            <path
              d="M15 8 L15.7 10.1 L17.8 10.8 L15.7 11.5 L15 13.6 L14.3 11.5 L12.2 10.8 L14.3 10.1 Z"
              fill="var(--accent)"
              className="rat-sparkle-b"
            />
          </svg>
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
            placeholder="Message Chuột, /rat, or drop files…"
            aria-label="Message composer"
            data-testid="workspace-composer-input"
            className="block max-h-[130px] min-h-[32px] w-full resize-none bg-transparent py-1 text-[14px] leading-relaxed text-[var(--ink)] placeholder:truncate placeholder:text-[var(--muted)] outline-none"
          />

          {isStreaming ? (
            <button
              type="button"
              data-testid="composer-stop-btn"
              onClick={onStopStreaming}
              aria-label="Stop generation"
              className="rat-hand-btn h-8 shrink-0 px-3 text-[12px] font-medium hover:border-[var(--danger)] hover:text-[var(--danger)]"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="composer-send-btn"
              disabled={!canSend}
              onClick={onSubmit}
              aria-label="Send message"
              className="group inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs transition-all duration-150 hover:scale-105 hover:bg-[var(--accent-hover)] active:scale-95 disabled:opacity-40 disabled:hover:scale-100 cursor-pointer disabled:cursor-not-allowed"
            >
              <ArrowUp className="h-4 w-4 transition-transform duration-150 group-hover:-translate-y-0.5" />
            </button>
          )}
        </div>

        {/* Quiet whisper footer */}
        <div className="mt-2.5 flex items-center justify-between gap-3 px-1 text-[11.5px] text-[var(--muted)]">
          <div className="min-w-0 truncate">
            {routeHint ? (
              <span className="font-mono-tabular font-medium text-[var(--accent)]">
                → {routeHint}
              </span>
            ) : (
              <span className="truncate">
                drop PDF, MD, TXT anywhere · run /rat, save notes, or call agent…
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {activeDocLabel && (
              <span className="hidden max-w-[180px] truncate rounded-full border border-[var(--border-ink)] bg-[var(--sticker)] px-2.5 py-0.5 text-[11px] text-[var(--ink-secondary)] sm:inline-block">
                {activeDocLabel}
              </span>
            )}
            <button
              type="button"
              data-testid="shortcuts-toggle"
              onClick={onOpenShortcuts}
              title="Keyboard shortcuts & commands (?)"
              className="font-mono-tabular text-[11.5px] text-[var(--muted)] transition-colors hover:text-[var(--ink)] cursor-pointer"
            >
              ⌘K
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
