import { useCallback, useEffect, useState } from 'react';
import { parseUnifiedDiff } from '../engine/diffView';
import type { RuntimeStatusItem } from '../engine/ratCoreBridge';
import { formatStepCheckResult, formatStepStatusWord } from '../engine/runsModel';
import {
  fmtSecs,
  LIVE,
  shortModel,
  spendLabel,
  type TreeData,
  type TreeNode,
} from '../engine/treeView';
import { getAdjacentNodeIds, inferNeedsYouGateKind } from '../engine/uiMode';
import { appendDictatedText } from '../engine/voiceDictation';
import type {
  DecideNeedsYouParams,
  TreeActionResult,
  UpdateNodeParams,
} from '../hooks/useRuns';
import { useVoiceDictation } from '../hooks/useVoiceDictation';
import { DiffPreview } from './DiffPreview';
import { NeedsYouReplyForm } from './NeedsYouReplyForm';

interface GraphNodeInspectorProps {
  tree: TreeData;
  node: TreeNode;
  openQuestion?: string | null;
  onAnswerQuestion?: (nodeId: string, answer: string) => Promise<TreeActionResult>;
  onDecideQuestion?: (params: DecideNeedsYouParams) => Promise<TreeActionResult>;
  onUpdateNode?: (params: UpdateNodeParams) => Promise<TreeActionResult>;
  onPauseRun?: () => Promise<void>;
  onCancelRun?: () => Promise<void>;
  onSelectNode?: (nodeId: string) => void;
  runtimes?: RuntimeStatusItem[];
  superviseMode?: boolean;
  embeddedInSheet?: boolean;
  onClose: () => void;
}

const LANE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'agy-claude', label: 'Claude (quota)' },
  { id: 'agy-gemini', label: 'Gemini (quota)' },
  { id: 'claude', label: 'Claude' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'ollama', label: 'Ollama (local)' },
];

const QUICK_STEERING_CHIPS = [
  'Keep scope minimal',
  'Fix failing check first',
  'Do not touch unrelated files',
];

function statusClass(status: string): string {
  if (status === 'needs_you') return 'text-[var(--warning)]';
  if (status === 'failed') return 'text-[var(--danger)]';
  return 'text-[var(--muted)]';
}

function runtimeHint(laneId: string, runtimes: RuntimeStatusItem[]): string {
  if (laneId === 'auto') return 'auto-route';
  const rt = runtimes.find((r) => r.name === laneId);
  if (!rt) return '';
  if (!rt.available) return 'offline';
  if (rt.quota_source === 'unlimited') return 'local';
  if (typeof rt.h5_rem === 'number') return `${Math.round(rt.h5_rem)}% left`;
  return rt.healthy ? 'ready' : 'degraded';
}

export function GraphNodeInspector({
  tree,
  node,
  openQuestion,
  onAnswerQuestion,
  onDecideQuestion,
  onUpdateNode,
  onPauseRun,
  onCancelRun,
  onSelectNode,
  runtimes = [],
  superviseMode = false,
  embeddedInSheet = false,
  onClose,
}: GraphNodeInspectorProps) {
  const [lanePickerOpen, setLanePickerOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState(node.goal || '');
  const [diffExpanded, setDiffExpanded] = useState(false);
  const [confirmCancelRun, setConfirmCancelRun] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleGoalTranscript = useCallback((spoken: string) => {
    setGoalDraft((prev) => appendDictatedText(prev, spoken));
  }, []);

  const dictation = useVoiceDictation({ onTranscript: handleGoalTranscript });

  useEffect(() => {
    setLanePickerOpen(false);
    setEditOpen(false);
    setGoalDraft(node.goal || '');
    setDiffExpanded(false);
    setConfirmCancelRun(false);
    setActionError(null);
  }, [node.id, node.goal]);

  useEffect(() => {
    if (!editOpen && dictation.listening) {
      dictation.stop();
    }
  }, [editOpen, dictation]);

  useEffect(() => {
    if (embeddedInSheet) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [embeddedInSheet, onClose]);

  const isRoot = node.id === tree.root.id;
  const heading = (isRoot ? node.goal?.trim() || tree.goal : node.goal).split('\n')[0];
  const checkCmd = isRoot ? tree.root_check : node.check;
  const statusWord = formatStepStatusWord(node.status);
  const checkResult = formatStepCheckResult(node, isRoot ? tree.root_check : undefined);
  const modelText = shortModel(node.model) || node.model || '';
  const timeText = node.seconds !== undefined && node.seconds > 0 ? fmtSecs(node.seconds) : '';
  const spendText = spendLabel(node);
  const attemptsSummary = [
    node.attempts && node.attempts > 1 ? `${node.attempts} attempts` : '',
    node.replans && node.replans > 0
      ? `${node.replans} ${node.replans === 1 ? 'replan' : 'replans'}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const files = node.changed_files && node.changed_files.length > 0 ? node.changed_files : [];
  const diffText = node.diff?.trim() ? node.diff : null;
  const diffSummary = diffText ? parseUnifiedDiff(diffText) : null;
  const isTreeRunning = LIVE.has(tree.status) && tree.status === 'running';
  const canCancelTree =
    Boolean(onCancelRun) &&
    (tree.status === 'running' || tree.status === 'paused' || tree.status === 'needs_you');
  const canSteer = Boolean(onUpdateNode) && !node.group;
  const gateKind = inferNeedsYouGateKind(openQuestion);

  async function runNodeAction(params: UpdateNodeParams) {
    if (!onUpdateNode || actionBusy) return;
    if (dictation.listening) dictation.stop();
    setActionBusy(true);
    setActionError(null);
    const res = await onUpdateNode(params);
    setActionBusy(false);
    if (!res.ok) {
      setActionError(res.error || 'Could not update step.');
    } else {
      setLanePickerOpen(false);
      setEditOpen(false);
    }
  }

  function appendChip(chip: string) {
    setGoalDraft((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return chip;
      if (trimmed.toLowerCase().includes(chip.toLowerCase())) return prev;
      return `${trimmed}\n- ${chip}`;
    });
  }

  const btnCls = superviseMode
    ? 'min-h-[44px] rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[13px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer disabled:cursor-default'
    : 'h-8 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer disabled:cursor-default';

  const primaryBtnCls = superviseMode
    ? 'min-h-[44px] rounded-[6px] bg-[var(--btn-primary)] px-3.5 text-[13px] font-medium whitespace-nowrap text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default'
    : 'h-8 rounded-[6px] bg-[var(--btn-primary)] px-3 text-[12px] font-medium whitespace-nowrap text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default';

  const stepNav = getAdjacentNodeIds(tree, node.id);

  return (
    <aside
      data-testid="node-detail-panel"
      aria-label="Step details"
      className={`flex h-full min-h-0 w-full flex-col bg-[var(--bg)] text-[14px] text-[var(--ink)] ${
        embeddedInSheet ? '' : 'border-l border-[var(--border)]'
      }`}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-2.5">
        <span className={`text-[13px] font-medium ${statusClass(node.status)}`}>
          {statusWord}
          {checkResult && checkResult !== statusWord ? ` · ${checkResult}` : ''}
        </span>
        <div className="flex items-center gap-1.5">
          {superviseMode && onSelectNode && stepNav.total > 1 && (
            <div className="flex items-center gap-1" data-testid="inspector-step-nav">
              <button
                type="button"
                disabled={!stepNav.prevId}
                data-testid="inspector-prev-step-btn"
                aria-label="Previous step"
                onClick={() => stepNav.prevId && onSelectNode(stepNav.prevId)}
                className="min-h-[44px] rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-default"
              >
                Prev
              </button>
              <span className="px-1 text-[12px] text-[var(--muted)] tabular-nums">
                {stepNav.index}/{stepNav.total}
              </span>
              <button
                type="button"
                disabled={!stepNav.nextId}
                data-testid="inspector-next-step-btn"
                aria-label="Next step"
                onClick={() => stepNav.nextId && onSelectNode(stepNav.nextId)}
                className="min-h-[44px] rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-default"
              >
                Next
              </button>
            </div>
          )}
          <button
            type="button"
            data-testid="close-node-panel-btn"
            onClick={onClose}
            className={`${
              superviseMode ? 'min-h-[44px] px-3' : 'px-2 py-1'
            } rounded-[6px] text-[13px] whitespace-nowrap text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
          >
            Close
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <h2 className="text-[15px] font-semibold leading-[1.4] text-[var(--ink)]">{heading}</h2>

        {openQuestion && (
          <section
            data-testid="inspector-needs-you-question"
            className="space-y-1.5 rounded-[8px] border border-[var(--warning)]/50 bg-[var(--bg-subtle)] px-3.5 py-3"
          >
            <h3 className="text-[12px] font-medium text-[var(--warning)]">Needs you</h3>
            <p className="whitespace-pre-wrap text-[14px] leading-[1.55] text-[var(--ink)]">
              {openQuestion}
            </p>
            {onAnswerQuestion ? (
              <NeedsYouReplyForm
                nodeId={node.id}
                onSubmitAnswer={onAnswerQuestion}
                onDecide={onDecideQuestion}
                gateKind={gateKind}
                superviseMode={superviseMode}
                testIdPrefix="inspector-needs-you-reply"
              />
            ) : (
              <p className="text-[12px] text-[var(--muted)]">Answer this in the RAT terminal.</p>
            )}
          </section>
        )}

        {/* Actionable Node Control Bar */}
        {canSteer && (
          <section
            data-testid="node-action-bar"
            className="space-y-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={actionBusy || isTreeRunning}
                data-testid="node-retry-btn"
                onClick={() =>
                  void runNodeAction({ nodeId: node.id, retry: true, resume: true })
                }
                className={primaryBtnCls}
              >
                Retry step
              </button>

              <button
                type="button"
                disabled={actionBusy || isTreeRunning}
                data-testid="node-retry-lane-toggle"
                aria-expanded={lanePickerOpen}
                onClick={() => {
                  setLanePickerOpen((prev) => !prev);
                  setEditOpen(false);
                }}
                className={btnCls}
              >
                Retry with lane
              </button>

              <button
                type="button"
                disabled={actionBusy || isTreeRunning}
                data-testid="node-edit-toggle"
                aria-expanded={editOpen}
                onClick={() => {
                  setEditOpen((prev) => !prev);
                  setLanePickerOpen(false);
                }}
                className={btnCls}
              >
                Edit instructions
              </button>

              <button
                type="button"
                disabled={actionBusy || isTreeRunning}
                data-testid="node-skip-btn"
                onClick={() =>
                  void runNodeAction({
                    nodeId: node.id,
                    status: node.status === 'skipped' ? 'waiting' : 'skipped',
                  })
                }
                className={btnCls}
              >
                {node.status === 'skipped' ? 'Unskip' : 'Skip'}
              </button>
            </div>

            {isTreeRunning && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <p className="text-[12px] text-[var(--muted)]">
                  Pause the run first to edit or retry a step.
                </p>
                {onPauseRun && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    data-testid="inspector-pause-run-btn"
                    onClick={() => void onPauseRun()}
                    className={btnCls}
                  >
                    Pause run
                  </button>
                )}
              </div>
            )}

            {lanePickerOpen && (
              <div
                data-testid="node-lane-picker"
                className="grid grid-cols-2 gap-1.5 border-t border-[var(--border)] pt-2.5"
              >
                {LANE_OPTIONS.map((opt) => {
                  const hint = runtimeHint(opt.id, runtimes);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={actionBusy}
                      data-testid={`node-lane-option-${opt.id}`}
                      onClick={() =>
                        void runNodeAction({
                          nodeId: node.id,
                          lane: opt.id,
                          retry: true,
                          resume: true,
                        })
                      }
                      className={`${
                        superviseMode ? 'min-h-[44px]' : 'min-h-9'
                      } flex flex-col items-start justify-center rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer`}
                    >
                      <span className="text-[13px] font-medium text-[var(--ink)]">{opt.label}</span>
                      {hint && <span className="text-[11px] text-[var(--muted)]">{hint}</span>}
                    </button>
                  );
                })}
              </div>
            )}

            {editOpen && (
              <div
                data-testid="node-edit-form"
                className="space-y-2 border-t border-[var(--border)] pt-2.5"
              >
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_STEERING_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      data-testid={`steering-chip-${chip.toLowerCase().replace(/\s+/g, '-')}`}
                      onClick={() => appendChip(chip)}
                      className={`${
                        superviseMode ? 'min-h-[44px] px-3' : 'h-7 px-2.5'
                      } rounded-[6px] border border-[var(--border)] bg-[var(--bg)] text-[12px] font-medium whitespace-nowrap text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
                    >
                      + {chip}
                    </button>
                  ))}
                </div>

                <textarea
                  value={goalDraft}
                  onChange={(e) => {
                    setGoalDraft(e.target.value);
                    if (dictation.error) dictation.clearError();
                  }}
                  rows={3}
                  aria-label="Step instructions"
                  data-testid="node-goal-textarea"
                  className="block w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[16px] leading-[1.45] text-[var(--ink)] outline-none focus:border-[var(--accent)] sm:text-[13px]"
                />

                {dictation.listening && (
                  <p data-testid="node-edit-listening" className="text-[12px] text-[var(--accent)]">
                    {dictation.interimText
                      ? `Listening: ${dictation.interimText}`
                      : 'Listening… speak instructions'}
                  </p>
                )}

                {dictation.error && (
                  <p className="text-[12px] text-[var(--danger)]">{dictation.error}</p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={actionBusy || goalDraft.trim().length === 0}
                    data-testid="node-save-retry-btn"
                    onClick={() =>
                      void runNodeAction({
                        nodeId: node.id,
                        goal: goalDraft.trim(),
                        retry: true,
                        resume: true,
                      })
                    }
                    className={primaryBtnCls}
                  >
                    Save &amp; retry
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy || goalDraft.trim().length === 0}
                    data-testid="node-save-only-btn"
                    onClick={() =>
                      void runNodeAction({
                        nodeId: node.id,
                        goal: goalDraft.trim(),
                      })
                    }
                    className={btnCls}
                  >
                    Save
                  </button>
                  {dictation.supported && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      aria-pressed={dictation.listening}
                      data-testid="node-edit-dictate-btn"
                      onClick={dictation.toggle}
                      className={`${
                        superviseMode ? 'min-h-[44px] px-3 text-[13px]' : 'h-8 px-2.5 text-[12px]'
                      } rounded-[6px] border font-medium whitespace-nowrap cursor-pointer ${
                        dictation.listening
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {dictation.listening ? 'Stop mic' : 'Dictate'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {actionError && (
              <p data-testid="node-action-error" className="text-[12px] text-[var(--danger)]">
                {actionError}
              </p>
            )}
          </section>
        )}

        {node.result && (
          <section className="space-y-1">
            <h3 className="text-[12px] font-medium text-[var(--muted)]">Result</h3>
            <p className="whitespace-pre-wrap text-[14px] leading-[1.55] text-[var(--ink)]">
              {node.result}
            </p>
          </section>
        )}

        {diffText && (
          <section className="space-y-2 border-t border-[var(--border)] pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[12px] font-medium text-[var(--muted)]">Code diff</h3>
              <button
                type="button"
                data-testid="node-toggle-diff-btn"
                aria-expanded={diffExpanded}
                onClick={() => setDiffExpanded((prev) => !prev)}
                className={`${
                  superviseMode ? 'min-h-[44px] px-3' : 'px-2 py-1'
                } rounded-[6px] text-[12px] font-medium whitespace-nowrap text-[var(--accent)] hover:bg-[var(--bg-hover)] cursor-pointer`}
              >
                {diffExpanded
                  ? 'Hide diff'
                  : diffSummary && (diffSummary.additions > 0 || diffSummary.deletions > 0)
                    ? `View diff (+${diffSummary.additions} -${diffSummary.deletions})`
                    : 'View diff'}
              </button>
            </div>
            {diffExpanded && <DiffPreview diff={diffText} superviseMode={superviseMode} />}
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

        {(modelText || node.lane || timeText || spendText || attemptsSummary) && (
          <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-y-1.5 border-t border-[var(--border)] pt-4 text-[13px] tabular-nums">
            {(modelText || node.lane) && (
              <>
                <dt className="text-[var(--muted)]">Model</dt>
                <dd className="font-mono text-[12.5px] text-[var(--ink)]">
                  {modelText || node.lane}
                </dd>
              </>
            )}
            {attemptsSummary && (
              <>
                <dt className="text-[var(--muted)]">Retries</dt>
                <dd className="text-[var(--ink)]">{attemptsSummary}</dd>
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

        {superviseMode && canCancelTree && onCancelRun && (
          <section className="border-t border-[var(--border)] pt-4">
            {confirmCancelRun ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] text-[var(--danger)]">
                  Stop this run completely?
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="confirm-cancel-run-btn"
                    onClick={() => {
                      setConfirmCancelRun(false);
                      void onCancelRun();
                    }}
                    className="min-h-[44px] rounded-[6px] bg-[var(--danger)] px-3.5 text-[13px] font-medium whitespace-nowrap text-white hover:opacity-90 cursor-pointer"
                  >
                    Confirm stop
                  </button>
                  <button
                    type="button"
                    data-testid="dismiss-cancel-run-btn"
                    onClick={() => setConfirmCancelRun(false)}
                    className={btnCls}
                  >
                    Keep open
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                data-testid="inspector-cancel-run-btn"
                onClick={() => setConfirmCancelRun(true)}
                className="min-h-[44px] rounded-[6px] px-3 text-[13px] font-medium text-[var(--danger)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Cancel entire run…
              </button>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
