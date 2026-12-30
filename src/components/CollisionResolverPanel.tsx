import type { CSSProperties } from 'react';
import { formatNodeStatusLabel, type WorkNode } from '../engine/workGraph';
import type { CollisionPair } from '../engine/workGraphQuickJump';
import { ExpandableFileDiffs } from './ExpandableFileDiffs';

interface CollisionResolverPanelProps {
  pair: CollisionPair;
  diffA?: string;
  diffB?: string;
  customWidthPx?: number | null;
  onMergeBranches: (pair: CollisionPair) => void;
  onQueueBehind: (firstNode: WorkNode, queuedNode: WorkNode, filePath: string) => void;
  onOpenNodeChat: (nodeId: string) => void;
  onClose: () => void;
}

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

function shortLabel(title: string, maxLen = 24): string {
  return title.length > maxLen ? `${title.slice(0, maxLen - 1)}…` : title;
}

export function CollisionResolverPanel({
  pair,
  diffA,
  diffB,
  customWidthPx,
  onMergeBranches,
  onQueueBehind,
  onOpenNodeChat,
  onClose,
}: CollisionResolverPanelProps) {
  const { nodeA, nodeB, sharedFiles, primaryFile } = pair;
  const effectiveDiffA = diffA || nodeA.diff;
  const effectiveDiffB = diffB || nodeB.diff;

  return (
    <aside
      aria-label="Shared file collision resolver"
      data-testid="collision-resolver-panel"
      style={
        customWidthPx
          ? ({ '--wg-chat-w': `${customWidthPx}px` } as CSSProperties)
          : undefined
      }
      className={`fixed inset-y-0 right-0 z-40 flex h-full w-full shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-[-8px_0_28px_rgba(20,20,19,0.06)] md:static md:z-10 md:border-l-0 ${
        customWidthPx
          ? 'max-w-[920px] md:w-[var(--wg-chat-w)]'
          : 'max-w-[680px] md:w-[50%] lg:w-[52%]'
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--warning)]">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--warning)]" aria-hidden="true" />
            <span>Shared file collision</span>
            <span aria-hidden="true" className="text-[var(--border)]">·</span>
            <span className="truncate text-[var(--ink-secondary)]">{sharedFiles.join(', ')}</span>
          </div>
          <h2 className="mt-1 font-editorial text-[19px] font-normal leading-snug tracking-[-0.01em] text-[var(--ink)]">
            Compare branches touching <span className="font-mono text-[16px]">{primaryFile}</span>
          </h2>
        </div>
        <button
          type="button"
          data-testid="collision-resolver-close"
          aria-label="Close collision resolver"
          onClick={onClose}
          className="rounded-[6px] px-2 py-1 text-[16px] leading-none text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
        >
          ×
        </button>
      </div>

      {/* 1-Click Resolution Actions (0 tokens) */}
      <div className="border-b border-[var(--border)] bg-[var(--bg-subtle)] px-5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="collision-merge-btn"
            onClick={() => onMergeBranches(pair)}
            className="rounded-[7px] bg-[var(--btn-primary)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-92 transition-opacity cursor-pointer"
          >
            Merge into 1 branch
          </button>
          <button
            type="button"
            data-testid="collision-queue-b-behind-a"
            onClick={() => onQueueBehind(nodeA, nodeB, primaryFile)}
            className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink)] hover:border-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/50 transition-colors cursor-pointer"
          >
            Queue &ldquo;{shortLabel(nodeB.title)}&rdquo; behind &ldquo;{shortLabel(nodeA.title)}&rdquo;
          </button>
          <button
            type="button"
            data-testid="collision-queue-a-behind-b"
            onClick={() => onQueueBehind(nodeB, nodeA, primaryFile)}
            className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] hover:bg-[var(--bg-hover)]/50 transition-colors cursor-pointer"
          >
            Queue &ldquo;{shortLabel(nodeA.title)}&rdquo; behind &ldquo;{shortLabel(nodeB.title)}&rdquo;
          </button>
        </div>
        <p className="mt-2 text-[12.5px] text-[var(--muted)]">
          Both actions are instant (0 tokens) and undoable with ⌘Z. Queueing clears the concurrent conflict arc right away.
        </p>
      </div>

      {/* Side-by-side / Stacked Branch Diff Comparison */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {[
          { label: 'Branch A', node: nodeA, diff: effectiveDiffA, testId: 'collision-branch-a' },
          { label: 'Branch B', node: nodeB, diff: effectiveDiffB, testId: 'collision-branch-b' },
        ].map(({ label, node, diff, testId }) => (
          <section
            key={node.id}
            data-testid={testId}
            className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--muted)]">
                  <span>{label}</span>
                  <span aria-hidden="true">·</span>
                  <span style={{ color: statusColor(node.status) }}>
                    {formatNodeStatusLabel(node)}
                  </span>
                </div>
                <h3 className="mt-0.5 text-[14px] font-medium leading-snug text-[var(--ink)]">
                  {node.title}
                </h3>
              </div>
              <button
                type="button"
                data-testid={`collision-open-chat-${node.id}`}
                onClick={() => onOpenNodeChat(node.id)}
                className="shrink-0 rounded-[6px] border border-[var(--border)] px-2 py-1 text-[12.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
              >
                Open chat →
              </button>
            </div>

            {node.summary && (
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                {node.summary}
              </p>
            )}

            <div className="mt-3">
              {node.files.length > 0 || diff ? (
                <ExpandableFileDiffs
                  nodeId={node.id}
                  files={node.files}
                  diff={diff}
                  autoExpandFirst={true}
                  highlightPaths={sharedFiles}
                />
              ) : (
                <div className="rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-[12.5px] text-[var(--muted)]">
                  No diff captured on this branch yet.
                </div>
              )}
            </div>
          </section>
        ))}
      </div>
    </aside>
  );
}
