import type { ReactNode } from 'react';
import type { QuickActionOption, WorkNode } from '../engine/workGraph';
import type { WaitingQueueItem } from '../engine/workGraphTriage';

interface AnswerChoicesProps {
  node: WorkNode;
  /** Its place among the questions that wait, from 1. */
  position: number;
  total: number;
  prevItem: WaitingQueueItem | null;
  nextItem: WaitingQueueItem | null;
  onJumpToItem: (item: WaitingQueueItem) => void;
  onAnswer: (node: WorkNode, answer: string) => void;
  /** What else the message box offers for this chat, at the end of the question's line. */
  children?: ReactNode;
}

/** What to offer when RAT does not know the chat's own answers. */
const PLAIN: readonly QuickActionOption[] = [
  { key: '1', label: 'Option 1', prompt: '1' },
  { key: '2', label: 'Option 2', prompt: '2' },
];

const NAV = 'px-1 text-[14px] leading-none hover:text-[var(--ink)] cursor-pointer';

/** The question a chat waits on and every answer it offers, as plain text at the top of the message box. */
export function AnswerChoices({ node, position, total, prevItem, nextItem, onJumpToItem, onAnswer, children }: AnswerChoicesProps) {
  return (
    <section
      aria-label={`${node.title} asks`}
      data-testid="answer-choices"
      className="mb-2 border-b border-[var(--border)]/70 pb-1.5 text-[12.5px] leading-snug"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 font-medium text-[var(--ink)] [overflow-wrap:anywhere]">
          {node.needsYouQuestion || 'It waits for your direction.'}
        </p>
        <div className="flex shrink-0 items-center gap-2.5 text-[11.5px] text-[var(--muted)]">
          {total > 1 && (
            <span className="flex items-center tabular-nums">
              {prevItem && (
                <button type="button" aria-label="Previous question" onClick={() => onJumpToItem(prevItem)} className={NAV}>
                  ‹
                </button>
              )}
              {position}/{total}
              {nextItem && (
                <button type="button" aria-label="Next question" onClick={() => onJumpToItem(nextItem)} className={NAV}>
                  ›
                </button>
              )}
            </span>
          )}
          {children}
        </div>
      </div>
      {/* Short answers share a line, a long one takes its own */}
      <div className="-mx-1.5 mt-1 flex flex-wrap gap-x-2">
        {(node.quickActions ?? PLAIN).map((a) => (
          <button
            key={a.key}
            type="button"
            data-testid={`answer-${a.key}`}
            onClick={() => onAnswer(node, a.prompt)}
            className="flex items-baseline gap-1.5 rounded-[6px] px-1.5 py-1 text-left text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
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
