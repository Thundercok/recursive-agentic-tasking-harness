import { memo } from 'react';
import { litCells, memoryTone, onTrackTone, type ChatHealth, type Tone } from '../engine/usage';
import { CellBar, TONE_COLOR } from './CellBar';

interface ChatHealthBarsProps {
  health: ChatHealth;
  busy: boolean;
  onFreshChat: () => void;
}

/** One chat's two measures: room left in it, and whether it still gets things right. They fail apart. */
export const ChatHealthBars = memo(function ChatHealthBars({ health, busy, onFreshChat }: ChatHealthBarsProps) {
  const bars: { name: string; hint: string; pct: number; tone: Tone }[] = [];
  if (health.memoryPct !== null) {
    bars.push({ name: 'Memory', hint: 'Room left in this chat', pct: health.memoryPct, tone: memoryTone(health.memoryPct) });
  }
  bars.push({
    name: 'On track',
    hint: 'Drops when you correct it, turns fail, or edits go in circles',
    pct: health.onTrackPct,
    tone: onTrackTone(health.onTrackPct),
  });

  return (
    <div data-testid="chat-health" className="mt-2 space-y-1.5 text-[12.5px]">
      <div className="flex flex-wrap gap-x-6 gap-y-1.5">
        {bars.map((b) => (
          <div key={b.name} title={b.hint} className="flex min-w-[190px] max-w-[260px] flex-1 items-center gap-2 whitespace-nowrap">
            <span className="text-[var(--muted)]">{b.name}</span>
            <CellBar lit={litCells(b.pct)} tone={b.tone} />
            <span className="tabular-nums text-[var(--ink-secondary)]">{b.pct}%</span>
          </div>
        ))}
      </div>
      {health.level !== 'ok' && (
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span style={{ color: TONE_COLOR[health.level === 'rot' ? 'empty' : 'low'] }}>{health.verdict}</span>
          <button
            type="button"
            data-testid="deep-chat-branch-handoff"
            disabled={busy}
            onClick={onFreshChat}
            className="font-medium text-[var(--accent)] hover:underline cursor-pointer disabled:text-[var(--muted)]"
          >
            {busy ? 'Summarizing…' : 'Continue in a fresh chat →'}
          </button>
        </div>
      )}
    </div>
  );
});
