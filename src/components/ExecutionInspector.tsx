import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  Loader2,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import type { ConversationMessage } from '../engine/workspaceStore';
import {
  formatQuotaCompact,
  formatTokensCompact,
  resolveActiveRuntime,
  type RatCoreLaneSelection,
  type RatCoreStatus,
  type RawLogPreview,
} from '../engine/ratCoreBridge';
import { MarkdownPreview } from './MarkdownPreview';
import { AnsiOutputView } from './AnsiOutputView';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { copyFeedbackLabel } from '../engine/clipboard';

interface ExecutionInspectorProps {
  open: boolean;
  onClose: () => void;
  message: ConversationMessage | null;
  status: RatCoreStatus | null;
  pinnedLane: RatCoreLaneSelection;
  rawPreview: RawLogPreview | null;
  loadingRaw: boolean;
  onFetchRawLog: (taskId: string) => void;
}

/**
 * Floating Execution Transparency Sheet (⌘I).
 * Separates Process Exit from Verification Verdict explicitly.
 */
export function ExecutionInspector({
  open,
  onClose,
  message,
  status,
  pinnedLane,
  rawPreview,
  loadingRaw,
  onFetchRawLog,
}: ExecutionInspectorProps) {
  const { state: copyDiffState, copy: copyDiff } = useCopyFeedback(1500);
  const copiedDiff = copyDiffState === 'copied';

  if (!open) return null;

  const exec = message?.execution ?? null;
  const activeRuntime = resolveActiveRuntime(status, pinnedLane);
  const quotaSummary = status?.available ? formatQuotaCompact(activeRuntime) : 'unavailable';

  const diffContent =
    exec?.diff ||
    (exec?.taskId && rawPreview?.ok && rawPreview.task_id === exec.taskId ? rawPreview.diff : '');
  const stdoutContent =
    exec?.stdout ||
    (exec?.taskId && rawPreview?.ok && rawPreview.task_id === exec.taskId ? rawPreview.stdout : '');
  const stderrContent =
    exec?.stderr ||
    (exec?.taskId && rawPreview?.ok && rawPreview.task_id === exec.taskId ? rawPreview.stderr : '');

  function handleCopyDiff() {
    if (!diffContent) return;
    void copyDiff(diffContent);
  }

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Execution transparency inspector"
    >
      <div
        className="fixed inset-0 bg-[rgba(11,18,21,0.38)] backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        data-testid="execution-inspector"
        className="rat-sheet workspace-fade-in relative z-10 flex h-full w-full max-w-[380px] flex-col overflow-hidden text-[12.5px]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <span className="font-display text-[15.5px] font-semibold leading-none text-[var(--ink)]">
            Execution Trace
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close execution inspector"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          {!exec ? (
            <div className="space-y-2 py-8 text-[13px] text-[var(--muted)]">
              <p className="font-display text-[15px] font-semibold text-[var(--ink)]">
                Nothing inspected yet
              </p>
              <p className="leading-relaxed">
                Send a message, run a <code className="font-mono-tabular text-[11.5px]">/rat</code> command, or click <strong className="font-medium text-[var(--ink)]">Inspect</strong> on any reply to review routing, process exit, verification, and diffs.
              </p>
            </div>
          ) : (
            <>
              {/* Routing & Agent */}
              <section className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">
                  Routing &amp; Agent
                </h3>
                <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-y-1.5 text-[12px]">
                  <dt className="text-[var(--muted)]">Handled by</dt>
                  <dd className="font-mono-tabular font-medium text-[var(--ink)]">{exec.agent}</dd>

                  <dt className="text-[var(--muted)]">Route</dt>
                  <dd className="font-mono-tabular text-[var(--ink-secondary)]">{exec.routeKind}</dd>

                  {exec.routeReason && (
                    <>
                      <dt className="text-[var(--muted)]">Reason</dt>
                      <dd className="text-[var(--ink-secondary)]">{exec.routeReason}</dd>
                    </>
                  )}

                  <dt className="text-[var(--muted)]">Escalation</dt>
                  <dd className={exec.escalated ? 'text-[var(--warn)]' : 'text-[var(--ink-secondary)]'}>
                    {exec.escalated ? exec.escalationNote || 'Escalated beyond local tier' : 'None (local)'}
                  </dd>

                  <dt className="text-[var(--muted)]">Stage</dt>
                  <dd className="font-mono-tabular text-[var(--ink-secondary)]">{exec.stage}</dd>
                </dl>
              </section>

              {/* Process vs Verification (Explicit Separation) */}
              <section className="space-y-2.5 border-t border-[var(--border)] pt-4">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">
                  Process vs. Verification
                </h3>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--sticker)] p-3">
                    <div className="text-[11px] text-[var(--muted)]">Process</div>
                    <div className="mt-1 flex items-center gap-1.5 font-mono-tabular text-[12px] font-medium text-[var(--ink)]">
                      {exec.processStatus === 'ok' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--ok)]" />
                      ) : exec.processStatus === 'refused' ? (
                        <AlertTriangle className="h-3.5 w-3.5 text-[var(--warn)]" />
                      ) : exec.processStatus === 'error' ? (
                        <XCircle className="h-3.5 w-3.5 text-[var(--danger)]" />
                      ) : (
                        <Terminal className="h-3.5 w-3.5 text-[var(--muted)]" />
                      )}
                      <span>
                        {typeof exec.exitCode === 'number'
                          ? `exit ${exec.exitCode}`
                          : exec.processStatus}
                      </span>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--border)] bg-[var(--sticker)] p-3">
                    <div className="text-[11px] text-[var(--muted)]">Verification</div>
                    <div
                      className={`mt-1 flex items-center gap-1.5 font-mono-tabular text-[12px] font-medium ${
                        exec.verification.status === 'verified'
                          ? 'text-[var(--ok)]'
                          : exec.verification.status === 'rejected'
                            ? 'text-[var(--danger)]'
                            : exec.verification.status === 'low'
                              ? 'text-[var(--warn)]'
                              : 'text-[var(--muted)]'
                      }`}
                    >
                      {exec.verification.status === 'verified' ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : exec.verification.status === 'rejected' ? (
                        <XCircle className="h-3.5 w-3.5" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5" />
                      )}
                      <span className="truncate">{exec.verification.status}</span>
                    </div>
                  </div>
                </div>

                <p className="text-[12px] text-[var(--ink-secondary)]">{exec.verification.label}</p>

                {exec.verification.unsupportedClaims &&
                  exec.verification.unsupportedClaims.length > 0 && (
                    <ul className="list-disc space-y-1 rounded-xl border border-[var(--warn)]/35 bg-[var(--warn-subtle)] py-2 pl-6 pr-3 text-[11.5px] text-[var(--ink)]">
                      {exec.verification.unsupportedClaims.map((claim, idx) => (
                        <li key={idx}>{claim}</li>
                      ))}
                    </ul>
                  )}
              </section>

              {/* Execution Steps */}
              {exec.steps.length > 0 && (
                <section className="space-y-2 border-t border-[var(--border)] pt-4">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">
                    Steps
                  </h3>
                  <ol className="space-y-1.5">
                    {exec.steps.map((step) => (
                      <li
                        key={step.id}
                        className="flex items-start justify-between gap-2 text-[12px]"
                      >
                        <span className="flex items-center gap-1.5 text-[var(--ink)]">
                          {step.status === 'done' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" />
                          ) : step.status === 'running' ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warn)]" />
                          )}
                          <span>{step.label}</span>
                        </span>
                        {step.detail && (
                          <span className="truncate font-mono-tabular text-[11px] text-[var(--muted)]">
                            {step.detail}
                          </span>
                        )}
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {/* Executed Commands */}
              {exec.commands && exec.commands.length > 0 && (
                <section className="space-y-2 border-t border-[var(--border)] pt-4">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">
                    Commands
                  </h3>
                  <div className="space-y-1.5">
                    {exec.commands.map((cmd, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-[var(--border)] bg-[var(--bg-code)] px-3 py-2 font-mono-tabular text-[11.5px]"
                      >
                        <div className="truncate text-[var(--ink)]">{cmd.command}</div>
                        <div className="mt-0.5 text-[10.5px] text-[var(--muted)]">
                          {cmd.transport || 'local'}
                          {typeof cmd.exitCode === 'number' ? ` · exit ${cmd.exitCode}` : ''}
                          {typeof cmd.latencyMs === 'number' ? ` · ${cmd.latencyMs}ms` : ''}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Diff & Raw Logs */}
              {(diffContent || stdoutContent || stderrContent || exec.taskId) && (
                <section className="space-y-2 border-t border-[var(--border)] pt-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">
                      Diff &amp; Raw Logs
                    </h3>
                    {diffContent ? (
                      <button
                        type="button"
                        onClick={handleCopyDiff}
                        className="inline-flex items-center gap-1 text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        {copiedDiff ? (
                          <>
                            <Check className="h-3 w-3 text-[var(--ok)]" />
                            <span className="text-[var(--ok)]">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>{copyFeedbackLabel(copyDiffState, 'Copy diff')}</span>
                          </>
                        )}
                      </button>
                    ) : exec.taskId ? (
                      <button
                        type="button"
                        disabled={loadingRaw}
                        onClick={() => onFetchRawLog(exec.taskId!)}
                        className="inline-flex items-center gap-1 text-[11.5px] text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        <FileCode2 className="h-3 w-3" />
                        <span>{loadingRaw ? 'Loading…' : 'Load raw log'}</span>
                      </button>
                    ) : null}
                  </div>

                  {diffContent && (
                    <MarkdownPreview content={`\`\`\`diff\n${diffContent}\n\`\`\``} />
                  )}

                  {stdoutContent && (
                    <AnsiOutputView
                      content={stdoutContent}
                      theme="light"
                      label="stdout"
                      viewportClassName="max-h-44"
                      testId="inspector-stdout-ansi"
                    />
                  )}

                  {stderrContent && (
                    <AnsiOutputView
                      content={stderrContent}
                      theme="light"
                      variant="danger"
                      label="stderr"
                      viewportClassName="max-h-36"
                      testId="inspector-stderr-ansi"
                    />
                  )}
                </section>
              )}

              {/* Cost & Active Runtime */}
              <section className="space-y-1.5 border-t border-[var(--border)] pt-4">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">
                  Cost &amp; Runtime
                </h3>
                <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-y-1 font-mono-tabular text-[11.5px]">
                  <dt className="font-sans text-[var(--muted)]">Tokens</dt>
                  <dd className="text-[var(--ink)]">
                    {exec.tokens ? formatTokensCompact(exec.tokens) : '—'}
                  </dd>
                  <dt className="font-sans text-[var(--muted)]">Duration</dt>
                  <dd className="text-[var(--ink)]">
                    {exec.seconds != null ? `${exec.seconds}s` : '—'}
                  </dd>
                  <dt className="font-sans text-[var(--muted)]">Active lane</dt>
                  <dd className="text-[var(--ink)]">{pinnedLane}</dd>
                  <dt className="font-sans text-[var(--muted)]">Lane quota</dt>
                  <dd className="text-[var(--ink-secondary)]">{quotaSummary}</dd>
                </dl>
              </section>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
