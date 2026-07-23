import { useEffect } from 'react';
import { formatStepCheckResult, formatStepStatusWord } from '../engine/runsModel';
import { fmtSecs, shortModel, spendLabel, type TreeData, type TreeNode } from '../engine/treeView';

interface GraphNodeInspectorProps {
  tree: TreeData;
  node: TreeNode;
  onClose: () => void;
}

function statusClass(status: string): string {
  if (status === 'needs_you') return 'text-[var(--warning)]';
  if (status === 'failed') return 'text-[var(--danger)]';
  return 'text-[var(--muted)]';
}

export function GraphNodeInspector({ tree, node, onClose }: GraphNodeInspectorProps) {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const isRoot = node.id === tree.root.id;
  const checkCmd = isRoot ? tree.root_check : node.check;
  const statusWord = formatStepStatusWord(node.status);
  const checkResult = formatStepCheckResult(node, isRoot ? tree.root_check : undefined);
  const modelText = shortModel(node.model) || node.model || '';
  const timeText = node.seconds !== undefined && node.seconds > 0 ? fmtSecs(node.seconds) : '';
  const spendText = spendLabel(node);
  const files = node.changed_files && node.changed_files.length > 0 ? node.changed_files : [];

  return (
    <aside
      data-testid="node-detail-panel"
      aria-label="Step details"
      className="flex h-full min-h-0 w-full flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[14px] text-[var(--ink)]"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
        <span className={`text-[13px] font-medium ${statusClass(node.status)}`}>
          {statusWord}
          {checkResult && checkResult !== statusWord ? ` · ${checkResult}` : ''}
        </span>
        <button
          type="button"
          data-testid="close-node-panel-btn"
          onClick={onClose}
          className="rounded-[6px] px-2 py-1 text-[13px] text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
        >
          Close
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <h2 className="text-[15px] font-semibold leading-[1.4] text-[var(--ink)]">
          {isRoot ? tree.goal.split('\n')[0] : node.goal}
        </h2>

        {node.result && (
          <section className="space-y-1">
            <h3 className="text-[12px] font-medium text-[var(--muted)]">Result</h3>
            <p className="text-[14px] leading-[1.55] text-[var(--ink)]">{node.result}</p>
          </section>
        )}

        {files.length > 0 && (
          <section className="space-y-1.5 border-t border-[var(--border)] pt-4">
            <h3 className="text-[12px] font-medium text-[var(--muted)]">Changed files</h3>
            <ul className="space-y-1 font-mono text-[12.5px] text-[var(--ink)]">
              {files.map((file) => (
                <li key={file} className="break-all">
                  {file}
                </li>
              ))}
            </ul>
          </section>
        )}

        {checkCmd && (
          <section className="space-y-1.5 border-t border-[var(--border)] pt-4">
            <h3 className="text-[12px] font-medium text-[var(--muted)]">Check</h3>
            <pre className="overflow-x-auto rounded-[6px] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink)]">
              {checkCmd}
            </pre>
          </section>
        )}

        {node.error_lines && node.error_lines.length > 0 && (
          <section className="space-y-1.5 border-t border-[var(--border)] pt-4">
            <h3 className="text-[12px] font-medium text-[var(--danger)]">Error</h3>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-[6px] border border-[var(--danger)]/35 bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[12.5px] leading-[1.5] text-[var(--danger)]">
              {node.error_lines.slice(-15).join('\n')}
            </pre>
          </section>
        )}

        {(modelText || timeText || spendText) && (
          <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-y-1.5 border-t border-[var(--border)] pt-4 text-[13px]">
            {modelText && (
              <>
                <dt className="text-[var(--muted)]">Model</dt>
                <dd className="font-mono text-[12.5px] text-[var(--ink)]">{modelText}</dd>
              </>
            )}
            {timeText && (
              <>
                <dt className="text-[var(--muted)]">Time</dt>
                <dd className="text-[var(--ink)]">{timeText}</dd>
              </>
            )}
            {spendText && (
              <>
                <dt className="text-[var(--muted)]">Usage</dt>
                <dd className="text-[var(--ink)]">{spendText}</dd>
              </>
            )}
          </dl>
        )}
      </div>
    </aside>
  );
}
