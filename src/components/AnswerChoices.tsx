import type { ReactNode } from 'react';
import type { WorkNode } from '../engine/workGraph';
import type { WaitingQueueItem } from '../engine/workGraphTriage';

interface AnswerChoicesProps {
  node: WorkNode;
  /** Its place among the questions that wait, from 1. */
  position: number;
  total: number;
  prevItem: WaitingQueueItem | null;
  nextItem: WaitingQueueItem | null;
  onJumpToItem: (item: WaitingQueueItem) => void;
  disabled?: boolean;
  compactActions?: boolean;
  onAnswer: (node: WorkNode, answer: string) => void;
  /** What else the message box offers for this chat, at the end of the question's line. */
  children?: ReactNode;
}

const NAV = 'px-1 text-[14px] leading-none hover:text-[var(--ink)] cursor-pointer';

/** The question a chat waits on and every answer it offers, as plain text at the top of the message box. */
export function AnswerChoices({ node, position, total, prevItem, nextItem, onJumpToItem, onAnswer, disabled, compactActions, children }: AnswerChoicesProps) {
  return (
    <section
      aria-label={`${node.title} asks`}
      data-testid="answer-choices"
      className="mb-2 border-b border-[var(--warning)]/35 pb-2 text-[12.5px] leading-snug"
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-[var(--warning)]/12 px-2 py-0.5 text-[11px] font-semibold text-[var(--warning)]">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--warning)]" />
          Answer · {node.title}
        </span>
        {total > 1 && (
          <span className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--muted)]">
            {prevItem && <button type="button" aria-label="Previous question" onClick={() => onJumpToItem(prevItem)} className={NAV}>‹</button>}
            <span className="tabular-nums">{position} of {total}</span>
            {nextItem && <button type="button" aria-label="Next question" onClick={() => onJumpToItem(nextItem)} className={NAV}>›</button>}
          </span>
        )}
      </div>
      <div className={compactActions ? 'flex items-start justify-between gap-2' : 'flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3'}>
        <p className="min-w-0 font-medium text-[var(--ink)] [overflow-wrap:anywhere]">
          {node.needsYouQuestion || 'It waits for your direction.'}
        </p>
        <div className="flex shrink-0 items-center gap-2.5 text-[12.5px] text-[var(--muted)]">
          {children}
        </div>
      </div>
      {/* Short answers share a line, a long one takes its own */}
      <div className="-mx-1.5 mt-1 flex flex-wrap gap-x-2">
        {(node.quickActions ?? []).map((a) => (
          <button
            key={a.key}
            type="button"
            data-testid={`answer-${a.key}`}
            disabled={disabled}
            onClick={() => onAnswer(node, a.prompt)}
            className="flex items-baseline disabled:opacity-50 disabled:cursor-default gap-1.5 rounded-[6px] px-1.5 py-1 text-left text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
          >
            <span className="text-[var(--accent)] tabular-nums">{a.key}</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{a.label}</span>
            {a.recommended && <span className="shrink-0 text-[11px] text-[var(--muted)]">suggested</span>}
          </button>
        ))}
      </div>
    </section>
  );
}
