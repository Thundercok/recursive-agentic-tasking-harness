import { useMemo } from 'react';
import { parseUnifiedDiff, type DiffLineKind } from '../engine/diffView';

interface DiffPreviewProps {
  diff: string;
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

export function DiffPreview({ diff }: DiffPreviewProps) {
  const parsed = useMemo(() => parseUnifiedDiff(diff), [diff]);

  if (parsed.lines.length === 0) return null;

  return (
    <div
      data-testid="diff-preview"
      className="overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]"
    >
      <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-1.5 text-[12px] text-[var(--muted)]">
        <span>
          {parsed.files} {parsed.files === 1 ? 'file' : 'files'} changed
        </span>
        <span className="font-mono">
          +{parsed.additions} -{parsed.deletions}
        </span>
      </div>
      <div className="max-h-[320px] overflow-auto py-1 font-mono text-[12px] leading-[1.5]">
        {parsed.lines.map((line, idx) => (
          <div
            key={idx}
            className={`whitespace-pre px-3 ${lineClass(line.kind)}`}
          >
            {line.text || ' '}
          </div>
        ))}
      </div>
    </div>
  );
}
