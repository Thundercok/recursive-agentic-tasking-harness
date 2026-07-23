import type { TreeData } from '../engine/treeView';
import type { ConversationMessage, WorkspaceConversation } from '../engine/workspaceStore';
import { formatStepCheckResult, formatStepStatusWord } from '../engine/runsModel';
import { MarkdownPreview } from './MarkdownPreview';

interface RunTextViewProps {
  conversation?: WorkspaceConversation | null;
  tree?: TreeData | null;
  onUndoDiff?: (messageId: string, diff: string) => void;
}

function messageStatusLine(msg: ConversationMessage): { text: string; tone: 'muted' | 'danger' | 'amber' } {
  if (msg.streaming) {
    return { text: 'running', tone: 'muted' };
  }
  const winner = msg.coreRun?.winner;
  if (
    msg.error ||
    winner?.verdict === 'rejected' ||
    (typeof winner?.exit_code === 'number' && winner.exit_code !== 0)
  ) {
    return { text: 'failed', tone: 'danger' };
  }
  if (winner?.verdict === 'verified') {
    return { text: 'done · check passed', tone: 'muted' };
  }
  return { text: 'done, unverified', tone: 'muted' };
}

function toneClass(tone: 'muted' | 'danger' | 'amber'): string {
  if (tone === 'danger') return 'text-[var(--danger)]';
  if (tone === 'amber') return 'text-[var(--warning)]';
  return 'text-[var(--muted)]';
}

export function RunTextView({ conversation, tree, onUndoDiff }: RunTextViewProps) {
  if (tree) {
    const step = tree.nodes.find((n) => !n.group) ?? tree.root;
    const statusWord = formatStepStatusWord(step.status);
    const checkText = formatStepCheckResult(step, tree.root_check);
    const tone =
      step.status === 'failed'
        ? 'danger'
        : step.status === 'needs_you'
          ? 'amber'
          : 'muted';

    return (
      <div className="h-full overflow-y-auto px-6 py-6" data-testid="run-text-view">
        <div className="mx-auto max-w-[680px] space-y-6">
          <div className="space-y-1">
            <p className="text-[14px] font-medium text-[var(--ink)]">{step.goal || tree.goal}</p>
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
    <div className="h-full overflow-y-auto px-6 py-6" data-testid="run-text-view">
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
          const diff = msg.coreRun?.winner?.diff;

          return (
            <div key={msg.id} className="space-y-3">
              {msg.content ? (
                <MarkdownPreview content={msg.content} />
              ) : msg.streaming ? (
                <p className="text-[14px] text-[var(--muted)]">Running…</p>
              ) : null}

              {msg.error && (
                <pre className="overflow-x-auto rounded-[6px] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[12px] text-[var(--danger)]">
                  {msg.error}
                </pre>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span className={toneClass(status.tone)}>{status.text}</span>
                {diff && onUndoDiff && (
                  <button
                    type="button"
                    onClick={() => onUndoDiff(msg.id, diff)}
                    className="rounded-[6px] px-2 py-0.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    Undo change
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
