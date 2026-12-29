import { useMemo, useState } from 'react';
import type { TreeData } from '../engine/treeView';
import type { ConversationMessage, WorkspaceConversation } from '../engine/workspaceStore';
import { parseUnifiedDiff } from '../engine/diffView';
import {
  formatStepCheckResult,
  formatStepStatusWord,
  resolveAssistantMessageStatus,
  resolveCoreRunWinner,
} from '../engine/runsModel';
import { buildContextualFollowUps } from '../engine/taskTemplates';
import type { RatCoreSessionMode } from '../hooks/useRatCore';
import { DiffPreview } from './DiffPreview';
import { MarkdownPreview } from './MarkdownPreview';

interface RunTextViewProps {
  conversation?: WorkspaceConversation | null;
  tree?: TreeData | null;
  superviseMode?: boolean;
  isAnyRunActive?: boolean;
  onRunFollowUp?: (prompt: string, mode: RatCoreSessionMode) => void;
  onOpenLaunchSheet?: () => void;
  onCheckUndo?: (conversationId: string, messageId: string, diff: string) => void;
  onConfirmUndo?: (conversationId: string, messageId: string, diff: string) => void;
  onCancelUndo?: (conversationId: string, messageId: string) => void;
}

function messageStatusLine(msg: ConversationMessage): { text: string; tone: 'muted' | 'danger' | 'amber' } {
  const status = resolveAssistantMessageStatus(msg);
  if (status === 'running') {
    return { text: 'running', tone: 'muted' };
  }
  if (status === 'failed') {
    return { text: 'failed', tone: 'danger' };
  }
  if (status === 'unverified') {
    return { text: 'done, unverified', tone: 'muted' };
  }
  const winner = resolveCoreRunWinner(msg);
  if (winner?.verdict === 'verified') {
    return { text: 'done · check passed', tone: 'muted' };
  }
  return { text: 'done', tone: 'muted' };
}

function candidateResultWord(verdict: string | undefined, exitCode: number): { text: string; tone: 'muted' | 'danger' } {
  if (verdict === 'rejected' || exitCode !== 0) {
    return { text: 'failed', tone: 'danger' };
  }
  if (verdict === 'verified') {
    return { text: 'check passed', tone: 'muted' };
  }
  return { text: 'done', tone: 'muted' };
}

function toneClass(tone: 'muted' | 'danger' | 'amber'): string {
  if (tone === 'danger') return 'text-[var(--danger)]';
  if (tone === 'amber') return 'text-[var(--warning)]';
  return 'text-[var(--muted)]';
}

export function RunTextView({
  conversation,
  tree,
  superviseMode = false,
  isAnyRunActive = false,
  onRunFollowUp,
  onOpenLaunchSheet,
  onCheckUndo,
  onConfirmUndo,
  onCancelUndo,
}: RunTextViewProps) {
  const [openDiffIds, setOpenDiffIds] = useState<Record<string, boolean>>({});

  const followUps = useMemo(
    () => (superviseMode && !tree ? buildContextualFollowUps(conversation) : []),
    [conversation, superviseMode, tree]
  );

  function toggleDiff(messageId: string) {
    setOpenDiffIds((prev) => ({ ...prev, [messageId]: !prev[messageId] }));
  }

  if (tree) {
    const step = tree.nodes.find((n) => !n.group) ?? tree.root;
    const isRoot = step.id === tree.root.id;
    const stepGoal = (isRoot ? (step.goal?.trim() || tree.goal) : step.goal) || tree.goal;
    const statusWord = formatStepStatusWord(step.status);
    const checkText = formatStepCheckResult(step, tree.root_check);
    const tone =
      step.status === 'failed'
        ? 'danger'
        : step.status === 'needs_you'
          ? 'amber'
          : 'muted';

    return (
      <div className="h-full overflow-y-auto px-4 py-5 sm:px-6 sm:py-6" data-testid="run-text-view">
        <div className="mx-auto max-w-[680px] space-y-6">
          <div className="space-y-1">
            <p className="text-[14px] font-medium text-[var(--ink)]">{stepGoal}</p>
            <p className={`text-[12px] ${toneClass(tone)}`}>
              {statusWord}
              {checkText && checkText !== statusWord ? ` · ${checkText}` : ''}
            </p>
          </div>

          {step.result && (
            <div className="border-t border-[var(--border)] pt-5">
              <MarkdownPreview content={step.result} />
            </div>
          )}

          {step.changed_files && step.changed_files.length > 0 && (
            <div className="space-y-1.5 border-t border-[var(--border)] pt-5">
              <div className="text-[12px] font-medium text-[var(--muted)]">Changed files</div>
              <ul className="space-y-1 font-mono text-[13px] text-[var(--ink)]">
                {step.changed_files.map((file) => (
                  <li key={file} className="break-all">
                    {file}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(step.check || tree.root_check) && (
            <div className="space-y-1.5 border-t border-[var(--border)] pt-5">
              <div className="text-[12px] font-medium text-[var(--muted)]">Check</div>
              <pre className="overflow-x-auto rounded-[6px] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[12px] text-[var(--ink)]">
                {step.check || tree.root_check}
              </pre>
            </div>
          )}

          {step.error_lines && step.error_lines.length > 0 && (
            <div className="space-y-1.5 border-t border-[var(--border)] pt-5">
              <div className="text-[12px] font-medium text-[var(--danger)]">Error</div>
              <pre className="overflow-x-auto rounded-[6px] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[12px] text-[var(--danger)]">
                {step.error_lines.join('\n')}
              </pre>
            </div>
          )}
        </div>
      </div>
    );
  }

  const messages = conversation?.messages ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden" data-testid="run-text-view">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6">
        <div className="mx-auto max-w-[680px] space-y-6">
          {messages.map((msg, idx) => {
            const isUser = msg.role === 'user';
            if (isUser) {
              return (
                <div
                  key={msg.id}
                  className={idx > 0 ? 'border-t border-[var(--border)] pt-6' : undefined}
                >
                  <p className="whitespace-pre-wrap text-[14px] font-medium leading-[1.6] text-[var(--ink)]">
                    {msg.content}
                  </p>
                </div>
              );
            }

            const status = messageStatusLine(msg);
            const winner = resolveCoreRunWinner(msg);
            const diff = winner?.diff?.trim() ? winner.diff : undefined;
            const diffSummary = diff ? parseUnifiedDiff(diff) : null;
            const diffExpanded = Boolean(openDiffIds[msg.id]);
            const candidates =
              msg.coreRun?.candidates && msg.coreRun.candidates.length >= 2
                ? msg.coreRun.candidates
                : null;
            const undo = msg.undoState;

            return (
              <div key={msg.id} className="space-y-3">
                {msg.content ? (
                  <MarkdownPreview content={msg.content} />
                ) : msg.streaming ? (
                  <p className="text-[14px] text-[var(--muted)]">Running…</p>
                ) : null}

                {candidates && (
                  <ul
                    data-testid="race-results"
                    className="divide-y divide-[var(--border)] rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] text-[13px]"
                  >
                    {candidates.map((cand, cIdx) => {
                      const res = candidateResultWord(cand.verdict, cand.exit_code);
                      return (
                        <li
                          key={`${cand.agent}-${cIdx}`}
                          className="flex items-center justify-between gap-3 px-3 py-2"
                        >
                          <span className="truncate font-medium text-[var(--ink)]">
                            {cand.agent}
                            {cand.is_winner && (
                              <span className="ml-2 text-[12px] font-medium text-[var(--accent)]">
                                won
                              </span>
                            )}
                          </span>
                          <span className={`shrink-0 text-[12px] ${toneClass(res.tone)}`}>
                            {res.text}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {msg.error && (
                  <pre className="overflow-x-auto rounded-[6px] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[12px] text-[var(--danger)]">
                    {msg.error}
                  </pre>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <span className={toneClass(status.tone)}>{status.text}</span>

                  {conversation && diff && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="toggle-diff-btn"
                        aria-expanded={diffExpanded}
                        onClick={() => toggleDiff(msg.id)}
                        className={`${
                          superviseMode ? 'min-h-[44px] px-3 text-[13px]' : 'px-2 py-0.5 text-[12px]'
                        } rounded-[6px] whitespace-nowrap text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
                      >
                        {diffExpanded
                          ? 'Hide diff'
                          : diffSummary && (diffSummary.additions > 0 || diffSummary.deletions > 0)
                            ? `View diff (+${diffSummary.additions} -${diffSummary.deletions})`
                            : 'View diff'}
                      </button>

                      {undo?.status === 'checking' ? (
                        <span className="text-[12px] text-[var(--muted)]">Checking…</span>
                      ) : undo?.status === 'confirm' ? (
                        <>
                          {onConfirmUndo && (
                            <button
                              type="button"
                              data-testid="undo-confirm-btn"
                              onClick={() => onConfirmUndo(conversation.id, msg.id, diff)}
                              className={`${
                                superviseMode ? 'min-h-[44px] px-3.5 text-[13px]' : 'px-2.5 py-1 text-[12px]'
                              } rounded-[6px] bg-[var(--btn-primary)] font-medium whitespace-nowrap text-white hover:opacity-90 cursor-pointer`}
                            >
                              Confirm undo
                            </button>
                          )}
                          {onCancelUndo && (
                            <button
                              type="button"
                              data-testid="undo-cancel-btn"
                              onClick={() => onCancelUndo(conversation.id, msg.id)}
                              className={`${
                                superviseMode ? 'min-h-[44px] px-3 text-[13px]' : 'px-2 py-1 text-[12px]'
                              } rounded-[6px] whitespace-nowrap text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
                            >
                              Cancel
                            </button>
                          )}
                        </>
                      ) : undo?.status !== 'reverted' && onCheckUndo ? (
                        <button
                          type="button"
                          data-testid="undo-check-btn"
                          onClick={() => onCheckUndo(conversation.id, msg.id, diff)}
                          className={`${
                            superviseMode ? 'min-h-[44px] px-3 text-[13px]' : 'px-2 py-0.5 text-[12px]'
                          } rounded-[6px] whitespace-nowrap text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
                        >
                          Undo change
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>

                {undo?.message && (
                  <p
                    data-testid="undo-status-message"
                    className={`text-[12px] ${
                      undo.status === 'conflict'
                        ? 'text-[var(--danger)]'
                        : 'text-[var(--muted)]'
                    }`}
                  >
                    {undo.message}
                  </p>
                )}

                {diff && diffExpanded && <DiffPreview diff={diff} superviseMode={superviseMode} />}
              </div>
            );
          })}
        </div>
      </div>

      {superviseMode && conversation && (onRunFollowUp || onOpenLaunchSheet) && (
        <div
          data-testid="supervise-chat-followups"
          className="rat-safe-bottom shrink-0 border-t border-[var(--border)] bg-[var(--bg)] pt-2.5"
        >
          <div className="mx-auto flex max-w-[680px] flex-wrap items-center gap-2">
            {onRunFollowUp &&
              followUps.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  disabled={isAnyRunActive}
                  data-testid={action.id}
                  onClick={() => onRunFollowUp(action.prompt, action.mode)}
                  className="min-h-[44px] rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 text-[13px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer disabled:cursor-default"
                >
                  {action.label}
                </button>
              ))}
            {onOpenLaunchSheet && (
              <button
                type="button"
                disabled={isAnyRunActive}
                data-testid="supervise-chat-custom-ask"
                onClick={onOpenLaunchSheet}
                className="min-h-[44px] rounded-[7px] bg-[var(--accent-subtle)] px-3.5 text-[13px] font-medium whitespace-nowrap text-[var(--accent)] hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default"
              >
                Ask / Dictate…
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
