import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { ESCAPE_PRIORITY } from '../engine/escapeStack';
import { agentName } from '../engine/turnSetup';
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
      data-testid="past-chat"
      style={style}
      className="fixed inset-x-0 top-0 z-30 flex flex-col rounded-b-[12px] border border-t-0 border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-[0_6px_22px_rgba(20,20,19,0.08)]"
    >
      <div className="flex items-start justify-between gap-3 px-5 pt-3 pb-2.5">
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
      <div ref={box} className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 pb-5 text-[14px] leading-relaxed [scrollbar-width:thin]">
        {files.length > 0 && (
          <details className="text-[12.5px] text-[var(--muted)]">
            <summary className="cursor-pointer hover:text-[var(--ink)]">
              {files.length} file{files.length === 1 ? '' : 's'}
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
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="ml-auto w-fit max-w-[82%] rounded-[16px] rounded-br-[4px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2">
              <MarkdownPreview content={m.content} />
            </div>
          ) : (
            <div key={m.id} className="mr-auto max-w-[88%] rounded-[16px] rounded-tl-[4px] border border-[var(--accent)]/30 px-3.5 py-2">
              <div className="mb-0.5 font-mono text-[11px] font-semibold tracking-[0.12em] text-[var(--accent)] uppercase">{agentName(m.agent || agent)}</div>
              <MarkdownPreview content={m.content} />
            </div>
          )
        )}
        {messages.length === 0 && (text ? <MarkdownPreview content={text} /> : <p className="text-[12.5px] text-[var(--muted)]">{empty}</p>)}
      </div>
    </aside>
  );
}
