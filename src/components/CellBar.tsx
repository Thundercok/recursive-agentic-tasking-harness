import { CELLS, type Tone } from '../engine/usage';

export const TONE_COLOR: Record<Tone, string> = {
  ok: 'var(--ok)',
  low: 'var(--warning)',
  empty: 'var(--danger)',
  unknown: 'var(--muted)',
};

/** Ten cells, `lit` of them filled. The number beside it says the same, so readers skip it. */
export function CellBar({ lit, tone }: { lit: number; tone: Tone }) {
  return (
    <span className="flex w-full gap-[3px]" aria-hidden="true">
      {Array.from({ length: CELLS }, (_, i) => (
        <span
          key={i}
          className="h-[7px] flex-1 rounded-[2px]"
          style={{ backgroundColor: i < lit ? TONE_COLOR[tone] : 'var(--border)' }}
        />
      ))}
    </span>
  );
}
