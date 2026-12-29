const SHOWN = 6;

/** What an agent has done so far in a running turn, the latest last. */
export function WorkingSteps({ steps, now }: { steps: readonly string[]; now: string }) {
  if (steps.length === 0) return null;
  const answering = now !== '' && now !== steps.at(-1);
  if (answering) return <p className="text-[12px] text-[var(--muted)]">{steps.length === 1 ? '1 step' : `${steps.length} steps`} so far</p>;
  const hidden = Math.max(0, steps.length - SHOWN);
  return (
    <ol data-testid="working-steps" className="space-y-0.5 text-[13px] leading-snug">
      {hidden > 0 && <li className="text-[12px] text-[var(--muted)]">{hidden} earlier</li>}
      {steps.slice(hidden).map((step, i, shown) => {
        const last = i === shown.length - 1;
        return (
          <li key={hidden + i} className={`flex gap-2 ${last ? 'text-[var(--ink)]' : 'text-[var(--muted)]'}`}>
            <span aria-hidden="true" className={last ? 'text-[var(--accent)]' : 'text-[var(--ok)]'}>{last ? '●' : '✓'}</span>
            <span className="min-w-0 truncate" title={step}>{step}</span>
          </li>
        );
      })}
    </ol>
  );
}
