import { useState } from 'react';
import { POOL_NAMES, usageRows, type UsagePool } from '../engine/usage';
import { CellBar, TONE_COLOR } from './CellBar';

const pctText = (v: number | null) => (v === null ? '—' : `${Math.round(v)}%`);

interface UsageCardProps {
  pools: readonly UsagePool[] | null;
  onRefresh?: () => void;
}

/** Turns left per agent: now in large, this week beside it. The exact percentages wait behind Details. */
export function UsageCard({ pools, onRefresh }: UsageCardProps) {
  const [open, setOpen] = useState(false);
  const rows = usageRows(pools ?? [], new Date());

  return (
    <section
      aria-label="Turns left"
      data-testid="rail-usage"
      className="space-y-3 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
    >
      {rows.length === 0 && (
        <p className="text-[12px] text-[var(--muted)]">{pools === null ? 'Reading usage…' : 'Usage is not measured yet'}</p>
      )}
      {rows.map((row) => (
        <div key={row.name} data-testid={`usage-${row.name.toLowerCase()}`}>
          <div className="flex items-baseline justify-between gap-2 whitespace-nowrap">
            <span className="text-[12px] text-[var(--ink-secondary)]">{row.name}</span>
            <span className="tabular-nums" title={row.label}>
              <span className="sr-only">{row.label}</span>
              <span aria-hidden="true">
                <span
                  className="text-[20px] font-semibold leading-none"
                  style={{ color: row.tone === 'ok' ? 'var(--ink)' : TONE_COLOR[row.tone] }}
                >
                  {row.now}
                </span>
                {row.week && <span className="text-[12px] text-[var(--muted)]"> / {row.week}</span>}
              </span>
            </span>
          </div>
          <div className="mt-1.5">
            <CellBar lit={row.cells} tone={row.tone} />
          </div>
          <p className="mt-1 text-[11px] text-[var(--muted)]">{row.note}</p>
        </div>
      ))}

      {rows.length > 0 && (
        <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="hover:text-[var(--ink)] cursor-pointer"
          >
            {open ? 'Hide details' : 'Details'}
          </button>
          {onRefresh && (
            <button
              type="button"
              aria-label="Refresh usage (0 tokens)"
              title="Refresh (0 tokens)"
              onClick={onRefresh}
              className="px-1 leading-none hover:text-[var(--ink)] cursor-pointer"
            >
              ↻
            </button>
          )}
        </div>
      )}
      {open && (
        <table className="w-full text-[11px] tabular-nums text-[var(--ink-secondary)]">
          <thead>
            <tr className="text-[var(--muted)]">
              <th className="text-left font-normal">Left</th>
              <th className="pl-2 text-right font-normal">5 hours</th>
              <th className="pl-2 text-right font-normal">Week</th>
            </tr>
          </thead>
          <tbody>
            {(pools ?? []).map((p) => (
              <tr key={p.pool}>
                <td>{POOL_NAMES[p.pool] ?? p.pool}</td>
                <td className="pl-2 text-right">{pctText(p.fiveHourPct)}</td>
                <td className="pl-2 text-right">{pctText(p.weekPct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
