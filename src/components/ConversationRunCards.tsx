import { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  FileDiff,
  Loader2,
  RotateCcw,
  Swords,
  Trophy,
} from 'lucide-react';
import { computeDiffStats, type AgentPCoreRunResponse } from '../engine/agentPCoreBridge';
import {
  CORE_TASK_PHASES,
  formatElapsedSeconds,
  getCorePhaseShort,
  getLaneAccent,
  type ActiveCoreTask,
} from '../engine/raceProgress';
import type { MessageUndoState } from '../engine/workspaceStore';
import { MarkdownPreview } from './MarkdownPreview';

export function InlineLiveRaceCard({ task }: { task: ActiveCoreTask }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const currentIdx = CORE_TASK_PHASES.indexOf(task.phase);

  useEffect(() => {
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [task.startedAt]);

  return (
    <section
      data-testid="inline-live-race-card"
      aria-live="polite"
      className="workspace-fade-in space-y-3 rounded-2xl border-[1.5px] border-[var(--line)] bg-[var(--sticker)] p-3.5 shadow-[0_2px_0_rgba(58,49,39,0.1)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="relative inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center">
            <span className="agent-p-verify-ripple absolute inset-0 rounded-full bg-[var(--accent)]" />
            <span className="relative h-2 w-2 rounded-full border border-[var(--line)] bg-[var(--marigold)]" />
          </span>
          <Swords className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="font-hand text-[18px] leading-none text-[var(--ink)]">
            {task.isRace
              ? `Live Multi-Agent Race (${task.lanes.length} lanes)`
              : `Running ${task.lanes[0]}`}
          </span>
        </div>

        <div className="flex items-center gap-2 font-mono-tabular text-[11px] text-[var(--ink-secondary)]">
          <span>{getCorePhaseShort(task.phase)}…</span>
          <span>·</span>
          <span>{formatElapsedSeconds(task.startedAt, nowMs)}</span>
        </div>
      </div>

      {/* 3-stage pipeline */}
      <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[10.5px]">
        {CORE_TASK_PHASES.map((phase, idx) => {
          const isDone = idx < currentIdx;
          const isCurrent = idx === currentIdx;
          return (
            <div key={phase} className="inline-flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 ${
                  isCurrent
                    ? 'border-[var(--line)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                    : isDone
                      ? 'border-[var(--ok)]/45 bg-[var(--ok-subtle)] text-[var(--ok)]'
                      : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--muted)]'
                }`}
              >
                <span>{idx + 1}.</span>
                <span>{getCorePhaseShort(phase)}</span>
              </span>
              {idx < CORE_TASK_PHASES.length - 1 && (
                <span aria-hidden="true" className="text-[var(--muted)]">
                  →
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* Per-lane wavy racing rails */}
      <div className="space-y-1.5">
        {task.lanes.map((lane, idx) => {
          const accent = getLaneAccent(idx);
          return (
            <div
              key={lane}
              className="flex items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono-tabular text-[11px]"
            >
              <span className="inline-flex w-24 shrink-0 items-center gap-1.5 truncate font-medium text-[var(--ink)]">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full border border-[var(--line)]/65"
                  style={{ backgroundColor: accent.dot }}
                />
                <span className="truncate">{lane}</span>
              </span>
              <div className="relative h-3.5 flex-1 overflow-hidden" aria-hidden="true">
                <svg
                  viewBox="0 0 180 14"
                  preserveAspectRatio="none"
                  className="h-full w-full"
                  fill="none"
                >
                  <line
                    x1="2"
                    y1="7"
                    x2="178"
                    y2="7"
                    stroke="var(--border-ink)"
                    strokeWidth="1.8"
                    strokeDasharray="2 7"
                  />
                  <path
                    d="M 2 7 Q 12 2, 22 7 T 42 7 T 62 7 T 82 7 T 102 7 T 122 7 T 142 7 T 162 7 T 178 7"
                    stroke={accent.stroke}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    className="agent-p-wave-flow"
                    style={{ animationDelay: `${idx * 220}ms` }}
                  />
                </svg>
                <div
                  className="agent-p-race-beacon pointer-events-none absolute inset-y-0 left-1 right-6 flex items-center"
                  style={{ animationDelay: `${idx * 220}ms` }}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full border border-[var(--line)]"
                    style={{ backgroundColor: accent.stroke }}
                  />
                </div>
              </div>
              <span className="shrink-0 text-[10.5px]" style={{ color: accent.badgeText }}>
                {getCorePhaseShort(task.phase)}…
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function InlineVerifiedDiffCard({
  messageId,
  run,
  undoState,
  onCheckUndoPatch,
  onApplyUndoPatch,
}: {
  messageId: string;
  run: AgentPCoreRunResponse;
  undoState?: MessageUndoState;
  onCheckUndoPatch: (messageId: string, patch: string) => void;
  onApplyUndoPatch: (messageId: string, patch: string) => void;
}) {
  const [diffExpanded, setDiffExpanded] = useState(true);
  const diffText = run.winner?.diff ?? '';
  const stats = computeDiffStats(diffText);
  const hasDiff = Boolean(diffText.trim());
  const status = undoState?.status ?? 'idle';

  return (
    <div
      data-testid="inline-verified-diff-card"
      className="space-y-2.5 rounded-2xl border border-[var(--border-ink)] bg-[var(--sticker)] p-3.5 text-[12px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-mono-tabular">
          <Trophy className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
          <span className="font-medium text-[var(--ink)]">
            {run.winner?.agent || run.candidates?.[0]?.agent || 'agent_p_core'}
          </span>
          {run.winner?.verdict && (
            <span
              className={
                run.winner.verdict === 'verified'
                  ? 'text-[var(--ok)]'
                  : run.winner.verdict === 'rejected'
                    ? 'text-[var(--danger)]'
                    : 'text-[var(--warn)]'
              }
            >
              · {run.winner.verdict}
            </span>
          )}
          {hasDiff && (
            <span className="text-[var(--muted)]">
              · {stats.files}f{' '}
              <span className="text-[var(--ok)]">+{stats.additions}</span>{' '}
              <span className="text-[var(--danger)]">-{stats.deletions}</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {hasDiff && (
            <button
              type="button"
              onClick={() => setDiffExpanded((v) => !v)}
              className="agent-p-soft-chip inline-flex items-center gap-1 px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
            >
              <FileDiff className="h-3 w-3 text-[var(--accent)]" />
              <span>{diffExpanded ? 'hide diff' : 'show diff'}</span>
              <ChevronDown
                className={`h-3 w-3 transition-transform ${diffExpanded ? 'rotate-180' : ''}`}
              />
            </button>
          )}

          {hasDiff && status !== 'reverted' && (
            status === 'confirm' ? (
              <button
                type="button"
                data-testid="confirm-undo-patch-btn"
                onClick={() => onApplyUndoPatch(messageId, diffText)}
                className="agent-p-hand-btn agent-p-hand-btn-primary h-7 px-3 font-mono-tabular text-[11px]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Confirm Undo</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="check-undo-patch-btn"
                disabled={status === 'checking'}
                onClick={() => onCheckUndoPatch(messageId, diffText)}
                className="agent-p-hand-btn h-7 px-3 font-mono-tabular text-[11px]"
              >
                {status === 'checking' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RotateCcw className="h-3 w-3 text-[var(--accent)]" />
                )}
                <span>Undo patch</span>
              </button>
            )
          )}

          {status === 'reverted' && (
            <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[var(--ok)]">
              <Check className="h-3 w-3" />
              <span>reverted</span>
            </span>
          )}
        </div>
      </div>

      {/* Candidate summary strip when multi-agent race ran */}
      {run.candidates && run.candidates.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[var(--muted)]">
          <span>lanes:</span>
          {run.candidates.map((c, idx) => (
            <span
              key={c.task_id || `${c.agent}-${idx}`}
              className={c.is_winner ? 'font-medium text-[var(--ink)]' : ''}
            >
              {c.agent} ({c.verdict}){idx < run.candidates!.length - 1 ? ' ·' : ''}
            </span>
          ))}
        </div>
      )}

      {undoState?.message && (
        <p
          className={`rounded-xl border px-2.5 py-1.5 font-mono-tabular text-[11px] ${
            status === 'conflict'
              ? 'border-[var(--danger)]/35 bg-[var(--danger-subtle)] text-[var(--danger)]'
              : status === 'reverted'
                ? 'border-[var(--ok)]/35 bg-[var(--ok-subtle)] text-[var(--ok)]'
                : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-secondary)]'
          }`}
        >
          {undoState.message}
        </p>
      )}

      {hasDiff && diffExpanded && (
        <div className="max-h-[260px] overflow-auto rounded-xl border border-[var(--border)] bg-[var(--bg-code)]">
          <MarkdownPreview content={`\`\`\`diff\n${diffText}\n\`\`\``} />
        </div>
      )}
    </div>
  );
}
