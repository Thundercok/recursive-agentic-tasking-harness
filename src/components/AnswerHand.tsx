import type { QuickActionOption, WorkNode } from '../engine/workGraph';
import type { WaitingQueueItem } from '../engine/workGraphTriage';

interface AnswerHandProps {
  node: WorkNode;
  /** Its place among the questions that wait, from 1. */
  position: number;
  total: number;
  prevItem: WaitingQueueItem | null;
  nextItem: WaitingQueueItem | null;
  onJumpToItem: (item: WaitingQueueItem) => void;
  onAnswer: (node: WorkNode, answer: string) => void;
}

/** What to offer when RAT does not know the chat's own answers. */
const PLAIN: readonly QuickActionOption[] = [
  { key: '1', label: 'Option 1', prompt: '1' },
  { key: '2', label: 'Option 2', prompt: '2' },
];

const NAV =
  'rounded-[6px] px-1.5 text-[15px] leading-none text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer';

/** The question a chat waits on, with every answer it offers laid out like a hand of cards, right above the message box. */
export function AnswerHand({ node, position, total, prevItem, nextItem, onJumpToItem, onAnswer }: AnswerHandProps) {
  const actions = node.quickActions ?? PLAIN;
  const cards = actions.filter((a) => a.key !== '0');
  const goOn = actions.find((a) => a.key === '0');
  return (
    <section
      aria-label={`${node.title} asks`}
      data-testid="answer-hand"
      className="mb-2 rounded-[14px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 pt-3 pb-3.5"
    >
      <div className="flex items-center justify-center gap-2 text-[12px] text-[var(--muted)]">
        {total > 1 && prevItem && (
          <button type="button" aria-label="Previous question" onClick={() => onJumpToItem(prevItem)} className={NAV}>
            ‹
          </button>
        )}
        <span className="min-w-0 truncate">
          {node.title}
          {total > 1 && <span className="tabular-nums"> · {position} of {total}</span>}
        </span>
        {total > 1 && nextItem && (
          <button type="button" aria-label="Next question" onClick={() => onJumpToItem(nextItem)} className={NAV}>
            ›
          </button>
        )}
      </div>
      <p
        className="mx-auto mt-1 mb-3 max-w-[560px] text-center text-[19px] leading-snug text-[var(--ink)] [overflow-wrap:anywhere] [text-wrap:balance]"
        style={{ fontFamily: 'var(--font-serif)' }}
      >
        {node.needsYouQuestion || 'It waits for your direction.'}
      </p>
      <div className="grid gap-2 sm:auto-cols-fr sm:grid-flow-col sm:gap-2.5 sm:px-1">
        {cards.map((card, i) => {
          const off = i - (cards.length - 1) / 2; // how far from the middle of the hand
          return (
            <button
              key={card.key}
              type="button"
              data-testid={`answer-card-${card.key}`}
              onClick={() => onAnswer(node, card.prompt)}
              style={{ '--tilt': `${off * 1.6}deg`, '--drop': `${Math.abs(off) * 4}px` } as React.CSSProperties}
              className={`answer-card group flex min-h-[56px] items-start gap-3 rounded-[12px] border bg-[var(--bg)] p-3 text-left cursor-pointer sm:min-h-[138px] sm:flex-col sm:gap-1.5 ${
                card.recommended ? 'border-[var(--accent)]' : 'border-[var(--border)]'
              }`}
            >
              <span
                aria-hidden="true"
                className="text-[26px] leading-none text-[var(--accent)]"
                style={{ fontFamily: 'var(--font-serif)' }}
              >
                {card.key}
              </span>
              <span className="min-w-0 flex-1 text-[13px] leading-snug text-[var(--ink)] [overflow-wrap:anywhere]">{card.label}</span>
              {card.recommended && <span className="shrink-0 text-[11px] text-[var(--accent)]">Suggested</span>}
            </button>
          );
        })}
      </div>
      {goOn && (
        <div className="mt-3 text-center">
          <button
            type="button"
            data-testid="answer-card-0"
            onClick={() => onAnswer(node, goOn.prompt)}
            className="rounded-[7px] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
          >
            <span className="mr-1.5 text-[var(--accent)]">0</span>
            {goOn.label}
          </button>
        </div>
      )}
    </section>
  );
}
