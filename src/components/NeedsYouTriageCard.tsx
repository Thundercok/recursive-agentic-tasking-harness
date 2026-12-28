import { useState, type KeyboardEvent } from 'react';
import type { WorkNode } from '../engine/workGraph';
import type { WaitingQueueItem } from '../engine/workGraphTriage';

interface NeedsYouTriageCardProps {
  node: WorkNode;
  repoId: string;
  queueIndex: number;
  queueTotal: number;
  prevItem: WaitingQueueItem | null;
  nextItem: WaitingQueueItem | null;
  onJumpToItem: (item: WaitingQueueItem) => void;
  onResolve: (node: WorkNode, answer: string) => void;
}

export function NeedsYouTriageCard({
  node,
  repoId,
  queueIndex,
  queueTotal,
  prevItem,
  nextItem,
  onJumpToItem,
  onResolve,
}: NeedsYouTriageCardProps) {
  const [replyDraft, setReplyDraft] = useState('');

  const quickActions = node.quickActions ?? [
    { key: '1' as const, label: 'Option 1', prompt: '1' },
    { key: '2' as const, label: 'Option 2', prompt: '2' },
    ...(node.offersGoOnOrder === false
      ? []
      : [{ key: '0' as const, label: 'Go on until proven', prompt: '0' }]),
  ];

  const handleSubmit = () => {
    const trimmed = replyDraft.trim();
    if (!trimmed) return;
    onResolve(node, trimmed);
    setReplyDraft('');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <section
      aria-label="Needs your decision"
      data-testid="needs-you-triage-card"
      className="space-y-3 rounded-[9px] border border-[var(--accent)]/45 bg-[var(--accent-subtle)]/55 p-3"
    >
      {/* Top Triage Queue Strip */}
      <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--muted)]">
        <span className="truncate">
          <span className="font-medium text-[var(--accent)]">Needs you</span>
          {queueTotal > 0 && (
            <>
              {' '}
              · {queueIndex + 1} of {queueTotal}
            </>
          )}
          {' · '}
          {repoId}
        </span>
        {queueTotal > 1 && prevItem && nextItem && (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="triage-prev-btn"
              aria-label="Previous waiting decision"
              onClick={() => onJumpToItem(prevItem)}
              className="rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer"
            >
              ← Prev
            </button>
            <button
              type="button"
              data-testid="triage-next-btn"
              aria-label="Next waiting decision"
              onClick={() => onJumpToItem(nextItem)}
              className="rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer"
            >
              Next →
            </button>
          </div>
        )}
      </div>

      {/* Blocked Question */}
      <p className="text-[13px] font-medium leading-snug text-[var(--ink)]">
        {node.needsYouQuestion || 'Waiting for your direction before continuing.'}
      </p>

      {/* 1 / 2 / 0 Quick Decisions */}
      <div className="flex flex-col gap-1.5">
        {quickActions.map((opt) => (
          <button
            key={opt.key}
            type="button"
            data-testid={`triage-quick-${opt.key}`}
            onClick={() => onResolve(node, opt.prompt)}
            className="flex w-full items-center justify-between gap-2 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="font-mono text-[11px] font-semibold text-[var(--accent)]">
                {opt.key}
              </span>
              <span className="truncate">{opt.label}</span>
            </span>
            <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
              {queueTotal > 1 ? 'Answer →' : 'Answer'}
            </span>
          </button>
        ))}
      </div>

      {/* Inline Custom Reply */}
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          aria-label={`Custom answer for ${node.title}`}
          data-testid="triage-reply-input"
          value={replyDraft}
          onChange={(e) => setReplyDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Or type a custom answer…"
          className="min-w-0 flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
        />
        <button
          type="button"
          data-testid="triage-reply-submit"
          disabled={!replyDraft.trim()}
          onClick={handleSubmit}
          className="shrink-0 whitespace-nowrap rounded-[6px] bg-[var(--btn-primary)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 disabled:opacity-35 cursor-pointer"
        >
          Send
        </button>
      </div>
    </section>
  );
}
