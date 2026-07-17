import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Check, Copy, Pin, PinOff, Trash2 } from 'lucide-react';
import {
  isScrolledNearBottom,
  parseAnsiText,
  type AnsiSpan,
  type AnsiTheme,
} from '../engine/ansiRenderer';
import { HardwareLed } from './HardwareOrnaments';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { copyFeedbackLabel } from '../engine/clipboard';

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
  const { state: copyState, copy } = useCopyFeedback(1500);
  const copied = copyState === 'copied';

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
    void copy(plainText);
  }, [copy, plainText]);

  const screenSurfaceClass =
    variant === 'danger'
      ? 'bg-[#1a0a0c] text-[#ffc4c4]'
      : theme === 'light'
        ? 'owca-crt-screen--light bg-[#dfece7] text-[#0d2622]'
        : 'bg-[#071316] text-[#c6f3e8]';

  return (
    <div
      data-testid={testId}
      data-scroll-pinned={pinned ? 'true' : 'false'}
      data-ansi-theme={theme}
      data-surface="crt-monitor"
      className={`owca-crt-housing relative flex min-h-0 flex-1 flex-col overflow-hidden p-2.5 ${
        variant === 'danger' ? 'border-[#8f2e2e]' : ''
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-2 px-1.5 font-mono-tabular text-[10.5px] text-[#9bb8c4]">
        <div className="flex min-w-0 items-center gap-2">
          <HardwareLed
            tone={variant === 'danger' ? 'red' : pinned ? 'green' : 'amber'}
            size="xs"
            pulse={pinned && variant !== 'danger'}
          />
          {label && <span className="truncate font-semibold text-[#d2e6ec]">{label}</span>}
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
            className={`inline-flex items-center gap-1 rounded-[5px] border px-2 py-0.5 text-[10px] font-semibold transition-all cursor-pointer ${
              pinned
                ? 'border-[#38e0dc]/45 bg-[#123338] text-[#52e89d]'
                : 'border-[#f5b44c]/55 bg-[#36270e] text-[#f5b44c]'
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
            className="inline-flex items-center gap-1 rounded-[5px] border border-[#2d4452] bg-gradient-to-b from-[#253844] to-[#16242d] px-2 py-0.5 text-[10px] font-medium text-[#d2e6ec] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition-all hover:brightness-110 active:translate-y-[1px] disabled:opacity-35 cursor-pointer"
          >
            {copied ? <Check className="h-2.5 w-2.5 text-[#52e89d]" /> : <Copy className="h-2.5 w-2.5" />}
            <span>{copyFeedbackLabel(copyState)}</span>
          </button>

          {onClear && (
            <button
              type="button"
              data-testid="ansi-clear-btn"
              aria-label="Clear ANSI log"
              title="Clear captured log buffer"
              onClick={onClear}
              className="inline-flex items-center justify-center rounded-[5px] border border-[#2d4452] bg-gradient-to-b from-[#253844] to-[#16242d] p-1 text-[#9bb8c4] hover:text-[#d2e6ec] cursor-pointer"
            >
              <Trash2 className="h-2.5 w-2.5" />
            </button>
          )}
        </div>
      </div>

      <div className={`owca-crt-screen relative flex min-h-0 flex-1 flex-col ${screenSurfaceClass}`}>
        <div
          ref={scrollRef}
          data-testid={`${testId}-scroller`}
          onScroll={handleScroll}
          className={`relative z-10 overflow-auto px-3 py-2.5 font-mono-tabular text-[12px] leading-[1.48] ${viewportClassName}`}
        >
          {lines.length === 0 ? (
            <div className="py-2 text-[11.5px] opacity-60">Waiting for process output…</div>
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
            className="rat-hand-btn rat-hand-btn-primary absolute bottom-3 right-3 z-20 h-7 px-3 font-mono-tabular text-[11px]"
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
    </div>
  );
}
