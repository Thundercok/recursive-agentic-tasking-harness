import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { formatNodeStatusLabel, type WorkNode } from '../engine/workGraph';
import {
  computeCombinedDiffSummary,
  defaultMergedBranchTitle,
  type BranchMergeStrategy,
  type CombinedDiffSummary,
} from '../engine/workGraphMerge';
import { ExpandableFileDiffs } from './ExpandableFileDiffs';

interface BranchMergePanelProps {
  nodeA: WorkNode;
  nodeB: WorkNode;
  diffA?: string;
  diffB?: string;
  customWidthPx?: number | null;
  onConfirmMerge: (payload: {
    summary: CombinedDiffSummary;
    title: string;
    strategy: BranchMergeStrategy;
    note: string;
  }) => void;
  onSwapParents?: () => void;
  onOpenNodeChat?: (nodeId: string) => void;
  onCancel: () => void;
}

const STRATEGIES: ReadonlyArray<{
  id: BranchMergeStrategy;
  label: string;
  detail: string;
}> = [
  {
    id: 'combine',
    label: 'Combine both & verify',
    detail: 'Keep non-overlapping edits from both branches and reconcile shared files.',
  },
  {
    id: 'prefer_a',
    label: 'Prefer Branch A',
    detail: 'Keep Branch A changes on overlapping files and rebase Branch B on top.',
  },
  {
    id: 'prefer_b',
    label: 'Prefer Branch B',
    detail: 'Keep Branch B changes on overlapping files and rebase Branch A on top.',
  },
];

function statusColor(status: WorkNode['status']): string {
  switch (status) {
    case 'needs_you':
      return 'var(--accent)';
    case 'running':
      return 'var(--ok)';
    case 'red':
      return 'var(--danger)';
    case 'queued':
      return 'var(--warning)';
    default:
      return 'var(--muted)';
  }
}

export function BranchMergePanel({
  nodeA,
  nodeB,
  diffA,
  diffB,
  customWidthPx,
  onConfirmMerge,
  onSwapParents,
  onOpenNodeChat,
  onCancel,
}: BranchMergePanelProps) {
  const summary = useMemo(
    () => computeCombinedDiffSummary(nodeA, nodeB, diffA, diffB),
    [nodeA, nodeB, diffA, diffB]
  );

  const [title, setTitle] = useState(() => defaultMergedBranchTitle(summary));
  const [strategy, setStrategy] = useState<BranchMergeStrategy>('combine');
  const [note, setNote] = useState('');
  const [diffViewMode, setDiffViewMode] = useState<'combined' | 'split'>('combined');

  const pairKey = `${nodeA.id}::${nodeB.id}`;
  useEffect(() => {
    setTitle(defaultMergedBranchTitle(summary));
    // Only reset the title when switching which two branches are being merged — never clobber edits on diff refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairKey]);

  const combinedFilesForDiff = useMemo(
    () =>
      summary.files.map((f) => ({
        path: f.path,
        added: f.totalAdded || undefined,
        removed: f.totalRemoved || undefined,
      })),
    [summary.files]
  );

  return (
    <aside
      aria-label="2-into-1 branch merge confirmation"
      data-testid="branch-merge-panel"
      style={
        customWidthPx
          ? ({ '--wg-chat-w': `${customWidthPx}px` } as CSSProperties)
          : undefined
      }
      className={`fixed inset-y-0 right-0 z-40 flex h-full w-full shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-[-8px_0_28px_rgba(20,20,19,0.06)] md:static md:z-10 md:border-l-0 ${
        customWidthPx
          ? 'max-w-[920px] md:w-[var(--wg-chat-w)]'
          : 'max-w-[700px] md:w-[50%] lg:w-[52%]'
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--muted)]">
            <span className="font-medium text-[var(--accent)]">2→1 Branch Merge</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {summary.totalFiles} file{summary.totalFiles === 1 ? '' : 's'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums text-[var(--ok)]">+{summary.totalAdded}</span>
            <span className="tabular-nums text-[var(--danger)]">−{summary.totalRemoved}</span>
            {summary.conflictingFiles.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-[var(--warning)] tabular-nums">
                  {summary.conflictingFiles.length} overlap{summary.conflictingFiles.length === 1 ? '' : 's'}
                </span>
              </>
            )}
          </div>
          <h2 className="mt-1 font-editorial text-[19px] font-normal leading-snug tracking-[-0.01em] text-[var(--ink)]">
            Confirm merged diff before creating branch
          </h2>
        </div>
        <button
          type="button"
          data-testid="branch-merge-close"
          aria-label="Close branch merge confirmation"
          onClick={onCancel}
          className="rounded-[6px] px-2 py-1 text-[16px] leading-none text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
        >
          ×
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* Visual 2 -> 1 Parent Comparison Strip */}
        <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border)]/70">
            <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
              Parent branches merging into 1
            </span>
            {onSwapParents && (
              <button
                type="button"
                data-testid="branch-merge-swap"
                onClick={onSwapParents}
                className="rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
              >
                Swap A / B
              </button>
            )}
          </div>

          <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {[
              { tag: 'Branch A', node: nodeA },
              { tag: 'Branch B', node: nodeB },
            ].map(({ tag, node }) => (
              <div
                key={node.id}
                className="rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-2.5"
              >
                <div className="flex items-center justify-between gap-1.5 font-mono text-[11px] text-[var(--muted)]">
                  <span>{tag}</span>
                  <span style={{ color: statusColor(node.status) }}>
                    {formatNodeStatusLabel(node)}
                  </span>
                </div>
                <div className="mt-1 truncate text-[12.5px] font-medium text-[var(--ink)]" title={node.title}>
                  {node.title}
                </div>
                <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] text-[var(--muted)]">
                  <span className="truncate">
                    {node.agent} · {node.files.length} file{node.files.length === 1 ? '' : 's'}
                  </span>
                  {onOpenNodeChat && (
                    <button
                      type="button"
                      onClick={() => onOpenNodeChat(node.id)}
                      className="text-[var(--ink-secondary)] hover:text-[var(--ink)] underline underline-offset-2 cursor-pointer"
                    >
                      inspect
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Explicit Combined File Summary Matrix */}
        <section
          data-testid="branch-merge-diff-summary"
          className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--border)]/70">
            <div>
              <h3 className="text-[12.5px] font-medium text-[var(--ink)]">
                Combined diff summary
              </h3>
              <p className="text-[12.5px] text-[var(--muted)] tabular-nums">
                {summary.totalFiles} touched file{summary.totalFiles === 1 ? '' : 's'} · +{summary.totalAdded} added · −{summary.totalRemoved} removed
                {summary.conflictingFiles.length > 0
                  ? ` · ${summary.conflictingFiles.length} shared file${summary.conflictingFiles.length === 1 ? '' : 's'} require reconciliation`
                  : ' · clean non-overlapping merge'}
              </p>
            </div>
            <div className="inline-flex rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setDiffViewMode('combined')}
                className={`rounded-[4px] px-2 py-0.5 cursor-pointer transition-colors ${
                  diffViewMode === 'combined'
                    ? 'bg-[var(--bg)] font-medium text-[var(--ink)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                Combined
              </button>
              <button
                type="button"
                onClick={() => setDiffViewMode('split')}
                className={`rounded-[4px] px-2 py-0.5 cursor-pointer transition-colors ${
                  diffViewMode === 'split'
                    ? 'bg-[var(--bg)] font-medium text-[var(--ink)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                By parent
              </button>
            </div>
          </div>

          {summary.files.length > 0 ? (
            <div className="mt-2.5 divide-y divide-[var(--border)]/60 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/35">
              {summary.files.map((entry) => (
                <div
                  key={entry.path}
                  className="flex items-center justify-between gap-3 px-3 py-1.5 font-mono text-[12.5px]"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span
                      className={`shrink-0 text-[11px] font-medium ${
                        entry.conflict
                          ? 'text-[var(--warning)]'
                          : entry.inA
                            ? 'text-[var(--ink-secondary)]'
                            : 'text-[var(--muted)]'
                      }`}
                    >
                      {entry.conflict ? 'A+B overlap' : entry.inA ? 'A' : 'B'}
                    </span>
                    <span className="truncate text-[var(--ink)]" title={entry.path}>
                      {entry.path}
                    </span>
                  </div>
                  <div className="shrink-0 flex items-center gap-1.5 tabular-nums text-[11px]">
                    {entry.totalAdded > 0 && (
                      <span className="text-[var(--ok)]">+{entry.totalAdded}</span>
                    )}
                    {entry.totalRemoved > 0 && (
                      <span className="text-[var(--danger)]">−{entry.totalRemoved}</span>
                    )}
                    {entry.totalAdded === 0 && entry.totalRemoved === 0 && (
                      <span className="text-[var(--muted)]">touched</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-2.5 text-[12.5px] text-[var(--muted)]">
              Neither branch has recorded file changes yet — merging will combine their context lineage into 1 node.
            </p>
          )}

          {/* Expandable Unified Diffs */}
          {(combinedFilesForDiff.length > 0 || summary.combinedDiffText) && (
            <div className="mt-3">
              {diffViewMode === 'combined' ? (
                <ExpandableFileDiffs
                  nodeId={`merge-preview:${nodeA.id}:${nodeB.id}`}
                  files={combinedFilesForDiff}
                  diff={summary.combinedDiffText || undefined}
                  autoExpandFirst={true}
                  highlightPaths={summary.conflictingFiles}
                />
              ) : (
                <div className="space-y-3">
                  <div>
                    <div className="mb-1 font-mono text-[11px] text-[var(--muted)]">
                      Branch A · {nodeA.title}
                    </div>
                    <ExpandableFileDiffs
                      nodeId={`merge-preview-a:${nodeA.id}`}
                      files={nodeA.files}
                      diff={diffA || nodeA.diff}
                      autoExpandFirst={false}
                      highlightPaths={summary.conflictingFiles}
                    />
                  </div>
                  <div>
                    <div className="mb-1 font-mono text-[11px] text-[var(--muted)]">
                      Branch B · {nodeB.title}
                    </div>
                    <ExpandableFileDiffs
                      nodeId={`merge-preview-b:${nodeB.id}`}
                      files={nodeB.files}
                      diff={diffB || nodeB.diff}
                      autoExpandFirst={false}
                      highlightPaths={summary.conflictingFiles}
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Merge Configuration: Title, Strategy, Note */}
        <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-3">
          <div>
            <label
              htmlFor="branch-merge-title-input"
              className="block font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]"
            >
              Merged branch title
            </label>
            <input
              id="branch-merge-title-input"
              type="text"
              aria-label="Merged branch title"
              data-testid="branch-merge-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Merge branch title"
              className="mt-1 w-full rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-3 py-1.5 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink-secondary)]"
            />
          </div>

          <div>
            <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
              Resolution strategy
            </div>
            <div className="mt-1.5 space-y-1.5">
              {STRATEGIES.map((opt) => {
                const active = strategy === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`branch-merge-strategy-${opt.id}`}
                    onClick={() => setStrategy(opt.id)}
                    className={`w-full rounded-[7px] border px-3 py-2 text-left transition-colors cursor-pointer ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                        : 'border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-[var(--ink)]">
                      <span>{opt.label}</span>
                      {active && (
                        <span className="font-mono text-[11px] text-[var(--accent)]">selected</span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[12.5px] text-[var(--muted)]">{opt.detail}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label
              htmlFor="branch-merge-note-input"
              className="block font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]"
            >
              Optional merge instruction
            </label>
            <input
              id="branch-merge-note-input"
              type="text"
              aria-label="Optional merge instruction"
              data-testid="branch-merge-note-input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Keep CLI flag ordering from A and run pytest after merge"
              className="mt-1 w-full rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-3 py-1.5 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink-secondary)]"
            />
          </div>
        </section>
      </div>

      {/* Explicit Confirmation Footer */}
      <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] bg-[var(--bg-subtle)]/70 px-5 py-3">
        <span className="text-[12.5px] text-[var(--muted)]">
          0 tokens · creates 1 merged node wired to both parents (⌘Z undoable)
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="branch-merge-cancel"
            onClick={onCancel}
            className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="branch-merge-confirm"
            onClick={() =>
              onConfirmMerge({
                summary,
                title: title.trim() || defaultMergedBranchTitle(summary),
                strategy,
                note: note.trim(),
              })
            }
            className="rounded-[7px] bg-[var(--btn-primary)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-92 transition-opacity cursor-pointer"
          >
            Confirm 2→1 Merge
          </button>
        </div>
      </div>
    </aside>
  );
}
