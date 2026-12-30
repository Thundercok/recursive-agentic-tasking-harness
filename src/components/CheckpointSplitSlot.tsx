import { memo } from 'react';
import type { SubtaskDraft, WorkNode } from '../engine/workGraph';
import { CheckpointItem } from './CheckpointItem';

export interface CheckpointSplitSlotProps {
  node: WorkNode;
  latestDiff?: string;
  open: boolean;
  assistBusy: 'split' | 'handoff' | null;
  splitDrafts: SubtaskDraft[] | null;
  onToggleOpen: () => void;
  onRetry: () => void;
  onHandoff: (node: WorkNode) => void;
  onCopyMarkdown: (node: WorkNode) => void;
  onExportMarkdown: (node: WorkNode) => void;
  onOpenSplit: (node: WorkNode) => void;
  onAiSplit: (node: WorkNode) => void;
  onChangeSplitDrafts: (updater: (prev: SubtaskDraft[] | null) => SubtaskDraft[] | null) => void;
  onCloseSplit: () => void;
  onSpawnSplitTasks: (node: WorkNode, drafts: readonly SubtaskDraft[]) => void;
}

export const CheckpointSplitSlot = memo(function CheckpointSplitSlot({
  node,
  latestDiff,
  open,
  assistBusy,
  splitDrafts,
  onToggleOpen,
  onRetry,
  onHandoff,
  onCopyMarkdown,
  onExportMarkdown,
  onOpenSplit,
  onAiSplit,
  onChangeSplitDrafts,
  onCloseSplit,
  onSpawnSplitTasks,
}: CheckpointSplitSlotProps) {
  return (
    <CheckpointItem
      nodeId={node.id}
      summary={node.summary}
      files={node.files}
      diff={node.diff || latestDiff}
      open={open}
      onToggle={onToggleOpen}
      actions={
        node.isCollapsedStack
          ? []
          : [
              { label: 'Retry', onRun: onRetry },
              { label: 'Handoff', onRun: () => onHandoff(node) },
              { label: 'Copy .md', onRun: () => onCopyMarkdown(node) },
              { label: 'Export', onRun: () => onExportMarkdown(node) },
              {
                label: 'Split tasks',
                testId: 'inspector-split-btn',
                onRun: () => onOpenSplit(node),
              },
              {
                label: assistBusy === 'split' ? 'Splitting…' : 'AI Split',
                testId: 'inspector-ai-split-btn',
                disabled: assistBusy === 'split',
                onRun: () => onAiSplit(node),
              },
            ]
      }
    >
      {splitDrafts && (
        <div
          data-testid="split-tasks-panel"
          className="space-y-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-medium text-[var(--ink)]">
              Split into parallel tasks (0 tok preview)
            </span>
            <button
              type="button"
              aria-label="Close split tasks panel"
              onClick={onCloseSplit}
              className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              ×
            </button>
          </div>
          <div className="space-y-2">
            {splitDrafts.map((draft, idx) => (
              <div key={idx} className="flex items-start gap-1.5">
                <div className="min-w-0 flex-1 space-y-1">
                  <input
                    type="text"
                    aria-label={`Subtask ${idx + 1} title`}
                    value={draft.title}
                    onChange={(e) => {
                      const val = e.target.value;
                      onChangeSplitDrafts((prev) =>
                        prev ? prev.map((it, i) => (i === idx ? { ...it, title: val } : it)) : prev
                      );
                    }}
                    placeholder="Subtask title"
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12.5px] font-medium text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    type="text"
                    aria-label={`Subtask ${idx + 1} prompt`}
                    value={draft.prompt}
                    onChange={(e) => {
                      const val = e.target.value;
                      onChangeSplitDrafts((prev) =>
                        prev ? prev.map((it, i) => (i === idx ? { ...it, prompt: val } : it)) : prev
                      );
                    }}
                    placeholder="Prompt sent to worker"
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[12.5px] text-[var(--ink-secondary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <button
                  type="button"
                  aria-label="Remove subtask"
                  onClick={() =>
                    onChangeSplitDrafts((prev) => (prev ? prev.filter((_, i) => i !== idx) : prev))
                  }
                  className="mt-1 px-1 text-[var(--muted)] hover:text-[var(--danger)] cursor-pointer"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() =>
                onChangeSplitDrafts((prev) => [...(prev ?? []), { title: 'New subtask', prompt: '' }])
              }
              className="text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              + Add task
            </button>
            <button
              type="button"
              data-testid="spawn-split-btn"
              onClick={() => onSpawnSplitTasks(node, splitDrafts)}
              className="rounded-[6px] bg-[var(--btn-primary)] px-3 py-1 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
            >
              Spawn {splitDrafts.length} tasks
            </button>
          </div>
        </div>
      )}
    </CheckpointItem>
  );
});
