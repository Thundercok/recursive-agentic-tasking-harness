import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { ESCAPE_PRIORITY } from '../engine/escapeStack';
import { agentName } from '../engine/turnSetup';
import { formatTokenCount } from '../engine/uiDisplay';
import type { RawLogEntry } from '../engine/workGraph';
import { useEscapeLayer } from '../hooks/useEscapeLayer';
import { MarkdownPreview } from './MarkdownPreview';
import { OlderTurnsButton } from './OlderTurnsButton';

interface PastChatViewProps {
  title: string;
  /** Where it comes from, how old it is. */
  about: string;
  messages: readonly RawLogEntry[];
  /** Notes kept instead of a chat. */
  text: string;
  /** Said when there are no messages. */
  empty: string;
  agent: string;
  files: readonly string[];
  /** The same column an open chat stands in; the graph behind it does not move. */
  style?: CSSProperties;
  /** Restore, Mark done, Bin. */
  actions: ReactNode;
  onClose: () => void;
  /** Turns before the first one shown (a long chat): "N older turns" reads them a page at a time. */
  olderTurns?: number;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  inactive?: boolean;
}

/** A chat that is over, to read: it looks like an open one, and opens at its end. */
export function PastChatView({
  title,
  about,
  messages,
  text,
  empty,
  agent,
  files,
  style,
  actions,
  onClose,
  olderTurns = 0,
  loadingOlder = false,
  onLoadOlder,
  inactive,
}: PastChatViewProps) {
  useEscapeLayer(true, ESCAPE_PRIORITY.pastChat, onClose);
  const box = useRef<HTMLDivElement>(null);
  const last = messages.at(-1)?.id;
  useLayoutEffect(() => {
    if (box.current && last) box.current.scrollTop = box.current.scrollHeight;
  }, [last]);

  // An older page goes in front: keep the turn the user was reading where it was.
  const olderRestoreRef = useRef<{ firstId: string | undefined; fromBottom: number } | null>(null);
  const handleLoadOlder = () => {
    if (!onLoadOlder || loadingOlder) return;
    const el = box.current;
    olderRestoreRef.current = { firstId: messages[0]?.id, fromBottom: el ? el.scrollHeight - el.scrollTop : 0 };
    onLoadOlder();
  };
  const first = messages[0]?.id;
  useLayoutEffect(() => {
    const pending = olderRestoreRef.current;
    if (!pending) return;
    const el = box.current;
    if (first !== pending.firstId) {
      olderRestoreRef.current = null;
      if (el) el.scrollTop = el.scrollHeight - pending.fromBottom;
    } else if (!loadingOlder) {
      olderRestoreRef.current = null; // nothing came
    }
  }, [first, loadingOlder]);
  return (
    <aside
      aria-label={`Past chat ${title}`}
      inert={inactive}
      data-testid="past-chat"
      style={style}
      className="absolute left-1/2 top-4 bottom-4 z-30 flex w-[calc(100%-2rem)] max-w-[960px] -translate-x-1/2 flex-col overflow-hidden rounded-[16px] border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_96%,transparent)] text-[var(--ink)] shadow-[0_20px_60px_rgba(0,0,0,0.34)] backdrop-blur-xl sm:top-8 sm:bottom-8"
    >
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border)]/80 px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 className="truncate text-[14px] font-medium">{title}</h2>
          <p className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">{about}</p>
        </div>
        <div className="flex shrink-0 items-center gap-3 text-[12.5px] text-[var(--muted)]">
          {actions}
          <button type="button" data-compact="true" aria-label="Close past chat" data-testid="past-chat-close" onClick={onClose} className="rounded-[6px] px-2 py-1 text-[16px] leading-none hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer">
            ×
          </button>
        </div>
      </div>
      <div ref={box} className="rat-thin-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
        <div className="mx-auto w-full max-w-[760px] space-y-3.5 text-[14px] leading-relaxed">
        {files.length > 0 && (
          <details className="mb-4 border-b border-[var(--border)]/70 pb-3 text-[12px] text-[var(--muted)]">
            <summary className="cursor-pointer hover:text-[var(--ink)]">
              Files · {files.length}
            </summary>
            <ul className="mt-1.5 space-y-0.5 font-mono text-[12.5px]">
              {files.map((f) => (
                <li key={f} className="truncate">{f}</li>
              ))}
            </ul>
          </details>
        )}
        {olderTurns > 0 && onLoadOlder && messages.length > 0 && (
          <OlderTurnsButton olderTurns={olderTurns} loading={loadingOlder} onClick={handleLoadOlder} />
        )}
        {messages.map((m) => {
          const isUser = m.role === 'user';
          return (
            <div key={m.id} className={`flex w-full ${isUser ? 'justify-end' : 'justify-start'}`}>
              <div className={`w-fit max-w-[88%] rounded-[14px] border px-3.5 py-2.5 ${isUser ? 'rounded-br-[4px] border-[var(--border)] bg-[var(--bg-subtle)]' : 'rounded-tl-[4px] border-[var(--border)] bg-[var(--bg)]'}`}>
                {!isUser && (
                  <div className="mb-1.5 flex items-center gap-2 border-b border-[var(--border)]/70 pb-1.5 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[var(--muted)]">
                    <span className="font-semibold text-[var(--accent)]">{agentName(m.agent || agent)}</span>
                    {formatTokenCount(m.tokens) && <span>· {formatTokenCount(m.tokens)} tok</span>}
                    {typeof m.checkPassed === 'boolean' && (
                      <span className={m.checkPassed ? 'text-[var(--ok)]' : 'text-[var(--danger)]'}>
                        · verification {m.checkPassed ? 'passed' : 'failed'}
                      </span>
                    )}
                  </div>
                )}
                <MarkdownPreview content={m.content} />
              </div>
            </div>
          );
        })}
        {messages.length === 0 && (text ? <MarkdownPreview content={text} /> : <p className="text-[12.5px] text-[var(--muted)]">{empty}</p>)}
        </div>
      </div>
    </aside>
  );
}
