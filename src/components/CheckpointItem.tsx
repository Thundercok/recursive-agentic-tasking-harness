import { memo, type ReactNode } from 'react';
import type { TouchedFileStat } from '../engine/workGraph';
import { ExpandableFileDiffs } from './ExpandableFileDiffs';

export interface CheckpointAction {
  label: string;
  onRun: () => void;
  disabled?: boolean;
  testId?: string;
}

interface CheckpointItemProps {
  nodeId: string;
  summary: string;
  files: readonly TouchedFileStat[];
  diff?: string;
  open: boolean;
  onToggle: () => void;
  actions: readonly CheckpointAction[];
  /** The split preview, when one is being made. */
  children?: ReactNode;
}

/** What the open chat has changed so far and what can be done from here: one line under its vitals until it is opened. */
export const CheckpointItem = memo(function CheckpointItem({ nodeId, summary, files, diff, open, onToggle, actions, children }: CheckpointItemProps) {
  const changed = files.length > 0 ? `${files.length} file${files.length === 1 ? '' : 's'}` : diff ? 'diff' : '';
  return (
    <div data-testid="checkpoint-item" className="mt-2 text-[12.5px]">
      <button
        type="button"
        aria-expanded={open}
        data-testid="checkpoint-toggle"
        onClick={onToggle}
        className="flex w-full items-center gap-1.5 text-left text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
      >
        <span aria-hidden="true" className={`text-[11px] transition-transform ${open ? 'rotate-90' : ''}`}>
          ▸
        </span>
        <span>Checkpoint</span>
        <span className="ml-auto font-mono text-[11px] tabular-nums">{changed}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2.5">
          {children}
          {summary && <p className="leading-relaxed text-[var(--ink-secondary)]">{summary}</p>}
          <div className="grid grid-cols-2 gap-1.5">
            {actions.map((a) => (
              <button
                key={a.label}
                type="button"
                data-testid={a.testId}
                disabled={a.disabled}
                onClick={a.onRun}
                className="rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)]/70 px-2 py-1 text-[12.5px] text-[var(--ink)] hover:border-[var(--ink-secondary)] disabled:text-[var(--muted)] cursor-pointer"
              >
                {a.label}
              </button>
            ))}
          </div>
          <ExpandableFileDiffs nodeId={nodeId} files={files} diff={diff} autoExpandFirst />
        </div>
      )}
    </div>
  );
});
