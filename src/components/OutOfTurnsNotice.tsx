import type { OutOfTurns } from '../engine/usage';

interface OutOfTurnsNoticeProps {
  dry: OutOfTurns;
  onSwitch: (agent: NonNullable<OutOfTurns['other']>['agent']) => void;
}

/** Said before the message goes out: eight were refused in one night while the desk already knew. */
export function OutOfTurnsNotice({ dry, onSwitch }: OutOfTurnsNoticeProps) {
  const { other } = dry;
  return (
    <div
      role="status"
      data-testid="out-of-turns"
      className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-[8px] bg-[var(--accent-subtle)] px-3 py-1.5 text-[12.5px] text-[var(--ink)]"
    >
      <span>{dry.text}</span>
      {other && (
        <button
          type="button"
          data-testid="out-of-turns-switch"
          onClick={() => onSwitch(other.agent)}
          className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 font-medium hover:border-[var(--ink-secondary)] cursor-pointer"
        >
          Use {other.name}
        </button>
      )}
    </div>
  );
}
