import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Check, Copy, Pin, PinOff, Trash2 } from 'lucide-react';
import {
  isScrolledNearBottom,
  parseAnsiText,
  type AnsiSpan,
  type AnsiTheme,
} from '../engine/ansiRenderer';

interface AnsiOutputViewProps {
  /** Raw terminal/process output containing optional ANSI SGR escape sequences. */
  content: string;
  /** Light linen or dark ink terminal color palette. */
  theme?: AnsiTheme;
  /** Optional header label (e.g., "stdout", "stderr", "Live ANSI stream"). */
  label?: string;
  /** Optional tone accent for compact error panels. */
  variant?: 'default' | 'danger';
  /** Optional Tailwind height/max-height classes for the scrollable viewport. */
  viewportClassName?: string;
  /** Optional callback to clear captured output. */
  onClear?: () => void;
  /** Optional test ID prefix for automated verification. */
  testId?: string;
}

function renderSpan(span: AnsiSpan, key: number) {
  const hasStyle =
    span.fg !== null ||
    span.bg !== null ||
    span.bold ||
    span.dim ||
    span.italic ||
    span.underline ||
    span.strikethrough;

  if (!hasStyle) {
    return <span key={key}>{span.text}</span>;
  }

  const decorations: string[] = [];
  if (span.underline) decorations.push('underline');
  if (span.strikethrough) decorations.push('line-through');

  return (
    <span
      key={key}
      style={{
        color: span.fg ?? undefined,
        backgroundColor: span.bg ?? undefined,
        fontWeight: span.bold ? 600 : undefined,
        opacity: span.dim ? 0.65 : undefined,
        fontStyle: span.italic ? 'italic' : undefined,
        textDecoration: decorations.length > 0 ? decorations.join(' ') : undefined,
      }}
    >
      {span.text}
    </span>
  );
}

/**
 * Real-time ANSI-to-HTML (React-safe styled spans) terminal output viewer with auto-scroll pinning.
 */
export function AnsiOutputView({
  content,
  theme = 'dark',
  label,
  variant = 'default',
  viewportClassName = 'min-h-0 flex-1',
  onClear,
  testId = 'ansi-output-view',
}: AnsiOutputViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const prevLineCountRef = useRef(0);

  const [pinned, setPinned] = useState(true);
  const [unreadLines, setUnreadLines] = useState(0);
  const [copied, setCopied] = useState(false);

  const lines = useMemo(() => parseAnsiText(content, theme), [content, theme]);
  const plainText = useMemo(() => lines.map((l) => l.plain).join('\n'), [lines]);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const handlePinToggle = useCallback(() => {
    setPinned((prev) => {
      const next = !prev;
      pinnedRef.current = next;
      if (next) {
        setUnreadLines(0);
        window.requestAnimationFrame(scrollToBottom);
      }
      return next;
    });
  }, [scrollToBottom]);

  const handleJumpToLatest = useCallback(() => {
    pinnedRef.current = true;
    setPinned(true);
    setUnreadLines(0);
    scrollToBottom();
  }, [scrollToBottom]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = isScrolledNearBottom(el.scrollTop, el.clientHeight, el.scrollHeight);
    if (nearBottom !== pinnedRef.current) {
      pinnedRef.current = nearBottom;
      setPinned(nearBottom);
      if (nearBottom) {
        setUnreadLines(0);
      }
    }
  }, []);

  // Auto-follow live output while pinned; count unread incoming lines when paused
  useEffect(() => {
    const delta = lines.length - prevLineCountRef.current;
    prevLineCountRef.current = lines.length;

    if (pinnedRef.current) {
      scrollToBottom();
      setUnreadLines(0);
    } else if (delta > 0) {
      setUnreadLines((prev) => prev + delta);
    } else if (lines.length === 0) {
      setUnreadLines(0);
    }
  }, [content, lines.length, scrollToBottom]);

  const handleCopy = useCallback(() => {
    if (!plainText) return;
    navigator.clipboard?.writeText(plainText).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }, [plainText]);

  const surfaceClass =
    variant === 'danger'
      ? 'border-[var(--danger)]/35 bg-[var(--danger-subtle)] text-[var(--danger)]'
      : theme === 'light'
        ? 'border-[var(--border)] bg-[#faf6ed] text-[#26201a]'
        : 'border-[var(--border)] bg-[#090a0c] text-[#e6e8ec]';

  const headerClass =
    theme === 'light'
      ? 'border-b border-[var(--border)] bg-[var(--bg-elevated)]/90 text-[var(--ink-secondary)]'
      : 'border-b border-white/10 bg-[#12141a] text-[#a3aab8]';

  return (
    <div
      data-testid={testId}
      data-scroll-pinned={pinned ? 'true' : 'false'}
      data-ansi-theme={theme}
      className={`relative flex min-h-0 flex-col overflow-hidden rounded-xl border ${surfaceClass}`}
    >
      <div
        className={`flex items-center justify-between gap-2 px-3 py-1.5 font-mono-tabular text-[10.5px] ${headerClass}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {label && <span className="truncate font-medium">{label}</span>}
          <span className="opacity-75">
            {lines.length} {lines.length === 1 ? 'line' : 'lines'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="ansi-pin-toggle"
            aria-pressed={pinned}
            aria-label={pinned ? 'Auto-scroll pinned (click to pause)' : 'Auto-scroll paused (click to pin)'}
            title={pinned ? 'Auto-scroll pinned to latest output' : 'Auto-scroll paused'}
            onClick={handlePinToggle}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] transition-colors cursor-pointer ${
              pinned
                ? 'border-[var(--ok)]/40 bg-[var(--ok)]/15 text-[var(--ok)]'
                : 'border-[var(--warn)]/45 bg-[var(--warn)]/15 text-[var(--warn)]'
            }`}
          >
            {pinned ? <Pin className="h-2.5 w-2.5" /> : <PinOff className="h-2.5 w-2.5" />}
            <span>{pinned ? 'Pinned' : 'Paused'}</span>
          </button>

          <button
            type="button"
            data-testid="ansi-copy-btn"
            aria-label="Copy plain output"
            title="Copy output without ANSI escape codes"
            disabled={!plainText}
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-full border border-current/20 px-2 py-0.5 text-[10px] opacity-80 transition-opacity hover:opacity-100 disabled:opacity-35 cursor-pointer"
          >
            {copied ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          {onClear && (
            <button
              type="button"
              data-testid="ansi-clear-btn"
              aria-label="Clear ANSI log"
              title="Clear captured log buffer"
              onClick={onClear}
              className="inline-flex items-center justify-center rounded-full border border-current/20 p-1 opacity-75 transition-opacity hover:opacity-100 cursor-pointer"
            >
              <Trash2 className="h-2.5 w-2.5" />
            </button>
          )}
        </div>
      </div>

      <div
        ref={scrollRef}
        data-testid={`${testId}-scroller`}
        onScroll={handleScroll}
        className={`overflow-auto px-3 py-2 font-mono-tabular text-[12px] leading-[1.45] ${viewportClassName}`}
      >
        {lines.length === 0 ? (
          <div className="py-2 text-[11.5px] opacity-55">Waiting for process output…</div>
        ) : (
          <pre className="m-0 whitespace-pre-wrap break-words font-inherit">
            {lines.map((line) => (
              <div key={line.id} data-ansi-line={line.id} className="min-h-[1.2em]">
                {line.spans.length > 0
                  ? line.spans.map((span, idx) => renderSpan(span, idx))
                  : '\u200b'}
              </div>
            ))}
          </pre>
        )}
      </div>

      {!pinned && (
        <button
          type="button"
          data-testid="ansi-jump-latest"
          onClick={handleJumpToLatest}
          className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/50 bg-[var(--accent)] px-3 py-1 font-mono-tabular text-[11px] font-medium text-white shadow-md transition-transform hover:scale-[1.03] active:scale-[0.97] cursor-pointer"
        >
          <ArrowDown className="h-3 w-3" />
          <span>
            {unreadLines > 0
              ? `Jump to latest (+${unreadLines})`
              : 'Jump to latest'}
          </span>
        </button>
      )}
    </div>
  );
}
