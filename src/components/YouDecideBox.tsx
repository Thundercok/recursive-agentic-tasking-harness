import type { YouDecideAsk } from '../engine/youDecide';

interface YouDecideBoxProps {
  ask: YouDecideAsk;
  isPending: boolean;
  disabled?: boolean;
  onPickOption: (optionText: string) => void;
}

export function YouDecideBox({
  ask,
  isPending,
  disabled = false,
  onPickOption,
}: YouDecideBoxProps) {
  const optionCount = ask.options.length;
  const keyHint =
    optionCount === 1
      ? 'press 1 or click · or type a reply'
      : optionCount > 1
        ? `press 1–${optionCount} or click · or type a reply`
        : 'type a reply below';

  return (
    <section
      aria-label="You decide"
      data-testid="you-decide-box"
      data-pending={isPending ? 'true' : 'false'}
      className={`agent-p-decide-box workspace-fade-in space-y-2.5 px-3.5 py-3 sm:px-4 sm:py-3.5 ${
        isPending ? '' : 'agent-p-decide-box--settled opacity-85'
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span
          className={`font-hand text-[15.5px] leading-none tracking-wide ${
            isPending ? 'text-[var(--warn)]' : 'text-[var(--muted)]'
          }`}
        >
          ▸ you decide
        </span>
        {isPending ? (
          <span className="font-mono-tabular text-[11px] text-[var(--muted)]">
            {keyHint}
          </span>
        ) : (
          <span className="font-hand text-[13.5px] leading-none text-[var(--muted)]">
            answered
          </span>
        )}
      </div>

      {ask.question && (
        <p className="text-[14px] font-medium leading-relaxed text-[var(--ink)] break-words">
          {ask.question}
        </p>
      )}

      {optionCount > 0 && (
        <div className="space-y-1.5 pt-0.5" role="group" aria-label="Decision options">
          {ask.options.map((opt, idx) => {
            const isRecommended = ask.recommended === idx;
            const num = idx + 1;
            return (
              <button
                key={`${num}-${opt}`}
                type="button"
                disabled={disabled}
                data-testid={`you-decide-option-${num}`}
                aria-label={`Option ${num}: ${opt}${isRecommended ? ' (recommended)' : ''}`}
                onClick={() => onPickOption(opt)}
                className={`agent-p-decide-option disabled:opacity-50 disabled:cursor-not-allowed ${
                  isRecommended ? 'agent-p-decide-option--recommended' : ''
                }`}
              >
                <kbd className="agent-p-decide-key font-mono-tabular">{num}</kbd>
                <span className="min-w-0 flex-1 text-[13.5px] leading-snug break-words">
                  {opt}
                </span>
                {isRecommended && (
                  <span className="shrink-0 font-hand text-[14px] leading-none text-[var(--ok)]">
                    recommended
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
