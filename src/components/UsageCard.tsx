import { useEffect, useState } from 'react';
import { POOL_NAMES, litCells, refillText, type Tone, type UsagePool } from '../engine/usage';
import { CellBar, TONE_COLOR } from './CellBar';

const pctText = (v: number | null) => (v === null ? 'n/a' : `${Math.round(v)}%`);

const SHORT_NAMES: Record<string, string> = {
  claude: 'Claude',
  'agy-gemini': 'Gemini',
  'agy-claude': 'AGY Claude',
};

const ORDER = ['claude', 'agy-gemini', 'agy-claude'] as const;

interface UsageCardProps {
  pools: readonly UsagePool[] | null;
  /** Currently equipped agent/lane so the card follows your active weapon automatically. */
  activePool?: string;
  onRefresh?: () => void;
}

/** Shows ONE pool at a time (defaults to the active weapon's pool). Use the arrows/dots to peek at others. */
export function UsageCard({ pools, activePool, onRefresh }: UsageCardProps) {
  const ordered = ORDER
    .map((id) => (pools ?? []).find((p) => p.pool === id))
    .filter((p): p is UsagePool => Boolean(p));

  const [selectedPool, setSelectedPool] = useState<string | null>(activePool ?? null);
  const [syncing, setSyncing] = useState(false);

  // Follow equipped weapon whenever it changes (if that lane has a quota pool).
  useEffect(() => {
    if (activePool && ORDER.includes(activePool as (typeof ORDER)[number])) {
      setSelectedPool(activePool);
    }
  }, [activePool]);

  const currentIdx = Math.max(
    0,
    ordered.findIndex((p) => p.pool === selectedPool)
  );
  const current = ordered[currentIdx] ?? null;
  const now = new Date();

  const handleRefresh = () => {
    if (!onRefresh || syncing) return;
    setSyncing(true);
    Promise.resolve(onRefresh()).finally(() => setTimeout(() => setSyncing(false), 600));
  };

  const step = (delta: number) => {
    if (ordered.length <= 1) return;
    const next = (currentIdx + delta + ordered.length) % ordered.length;
    setSelectedPool(ordered[next].pool);
  };

  return (
    <section
      aria-label="Quota"
      data-testid="rail-usage"
      className="space-y-2 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
    >
      <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
        <div className="flex items-center gap-1">
          {ordered.length > 1 && (
            <button
              type="button"
              data-compact="true"
              aria-label="Previous quota pool"
              onClick={() => step(-1)}
              className="px-1 leading-none hover:text-[var(--ink)] cursor-pointer"
            >
              ‹
            </button>
          )}
          <span className="font-medium uppercase tracking-wide">Quota</span>
          {ordered.length > 1 && (
            <button
              type="button"
              data-compact="true"
              aria-label="Next quota pool"
              onClick={() => step(1)}
              className="px-1 leading-none hover:text-[var(--ink)] cursor-pointer"
            >
              ›
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {ordered.length > 1 && (
            <div role="tablist" aria-label="Quota pools" className="flex items-center">
              {ordered.map((p, i) => {
                const poolLabel = SHORT_NAMES[p.pool] ?? p.pool;
                const active = i === currentIdx;
                return (
                  <button
                    key={p.pool}
                    type="button"
                    data-compact="true"
                    role="tab"
                    aria-selected={active}
                    aria-label={`${poolLabel} quota`}
                    title={poolLabel}
                    onClick={() => setSelectedPool(p.pool)}
                    className="flex h-5 w-4 items-center justify-center rounded-full cursor-pointer"
                  >
                    <span
                      aria-hidden="true"
                      className="h-[5px] w-[5px] rounded-full transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--ink)' : 'var(--border)',
                      }}
                    />
                  </button>
                );
              })}
            </div>
          )}
          {onRefresh && (
            <button
              type="button"
              data-compact="true"
              aria-label="Sync live usage"
              title="Sync live Claude & Antigravity usage"
              disabled={syncing}
              onClick={handleRefresh}
              className="rounded px-1 text-[12.5px] leading-none hover:text-[var(--ink)] cursor-pointer disabled:text-[var(--muted)]"
            >
              {syncing ? '…' : '↻'}
            </button>
          )}
        </div>
      </div>

      {!current && (
        <p className="text-[12.5px] text-[var(--muted)]">{pools === null ? 'Reading…' : 'No data'}</p>
      )}

      {current && (() => {
        const pct = current.nowPct;
        const blocked = current.status === 'blocked' || (pct !== null && pct <= 0);
        const tone: Tone =
          pct === null ? 'unknown' : blocked ? 'empty' : pct < 15 ? 'low' : 'ok';
        const value = pct === null ? 'Unavailable' : blocked ? '0%' : `${Math.round(pct)}%`;
        const name = SHORT_NAMES[current.pool] ?? POOL_NAMES[current.pool] ?? current.pool;
        const back = current.refillAt !== null ? refillText(current.refillAt, now) : null;

        return (
          <div data-testid={`usage-${name.toLowerCase().replace(/\s+/g, '-')}`}>
            <div className="flex items-baseline justify-between gap-2 whitespace-nowrap">
              <span className="text-[12.5px] font-medium text-[var(--ink)]">{name}</span>
              <span
                className={`${pct === null ? 'text-[12.5px]' : 'text-[18px]'} font-semibold tabular-nums leading-none`}
                style={{ color: tone === 'ok' ? 'var(--ink)' : TONE_COLOR[tone] }}
              >
                {value}
              </span>
            </div>
            <div className="mt-1.5">
              <CellBar lit={pct === null ? 0 : litCells(pct)} tone={tone} />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[11px] tabular-nums text-[var(--muted)]">
              <span>
                5h {pctText(current.fiveHourPct)} · wk {pctText(current.weekPct)}
              </span>
              {back && <span>{blocked ? `Back ${back}` : `↺ ${back}`}</span>}
            </div>
            {current.nowTurns !== null && !blocked && (
              <div className="mt-0.5 text-[11px] tabular-nums text-[var(--muted)]">
                ~{current.nowTurns} turns now{current.weekTurns !== null ? ` · ~${current.weekTurns} wk` : ''}
              </div>
            )}
          </div>
        );
      })()}
    </section>
  );
}
