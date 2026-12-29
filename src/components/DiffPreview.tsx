import { useMemo, useState } from 'react';
import { parseUnifiedDiff, type DiffLineKind } from '../engine/diffView';

interface DiffPreviewProps {
  diff: string;
  superviseMode?: boolean;
}

function lineClass(kind: DiffLineKind): string {
  switch (kind) {
    case 'add':
      return 'bg-emerald-500/12 text-[var(--ink)]';
    case 'del':
      return 'bg-red-500/12 text-[var(--danger)]';
    case 'hunk':
      return 'bg-[var(--bg-hover)] text-[var(--muted)]';
    case 'file':
      return 'font-semibold text-[var(--ink-secondary)]';
    default:
      return 'text-[var(--ink-secondary)]';
  }
}

export function DiffPreview({ diff, superviseMode = false }: DiffPreviewProps) {
  const parsed = useMemo(() => parseUnifiedDiff(diff), [diff]);
  const [wrapLines, setWrapLines] = useState(superviseMode);

  if (parsed.lines.length === 0) return null;

  return (
    <div
      data-testid="diff-preview"
      className="overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[12px] text-[var(--muted)]">
        <span className="tabular-nums">
          {parsed.files} {parsed.files === 1 ? 'file' : 'files'} changed
        </span>
        <div className="flex items-center gap-2">
          <span className="font-mono tabular-nums">
            +{parsed.additions} -{parsed.deletions}
          </span>
          <button
            type="button"
            aria-pressed={wrapLines}
            data-testid="diff-wrap-toggle"
            onClick={() => setWrapLines((prev) => !prev)}
            className={`${
              superviseMode ? 'min-h-[44px] px-2.5' : 'h-6 px-2'
            } rounded-[5px] border border-[var(--border)] bg-[var(--bg)] text-[11px] font-medium whitespace-nowrap text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
          >
            {wrapLines ? 'Wrapped' : 'Wrap'}
          </button>
        </div>
      </div>
      <div className="max-h-[320px] overflow-auto py-1 font-mono text-[12px] leading-[1.5]">
        {parsed.lines.map((line, idx) => (
          <div
            key={idx}
            className={`${wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'} px-3 ${lineClass(line.kind)}`}
          >
            {line.text || ' '}
          </div>
        ))}
      </div>
    </div>
  );
}
