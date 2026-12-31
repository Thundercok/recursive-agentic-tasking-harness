import { olderTurnsLabel } from '../engine/chatLog';

/** "N older turns · show 40 more" at the top of a long chat, open or shelved. */
export function OlderTurnsButton({
  olderTurns,
  loading,
  onClick,
}: {
  olderTurns: number;
  loading: boolean;
  onClick: () => void;
}) {
  return (
    <div className="flex justify-center py-1">
      <button
        type="button"
        data-testid="older-turns"
        onClick={onClick}
        disabled={loading}
        className="rounded-full border border-[var(--border)] px-3 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-60"
      >
        {olderTurnsLabel(olderTurns, loading)}
      </button>
    </div>
  );
}
