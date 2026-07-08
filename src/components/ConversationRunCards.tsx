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
import { HardwareLed } from './HardwareOrnaments';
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
      className="agent-p-reply-slip workspace-fade-in relative space-y-3 p-4 sm:p-5"
    >
      <div className="owca-seam-b flex flex-wrap items-center justify-between gap-2 pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <HardwareLed tone={task.isRace ? 'amber' : 'teal'} size="sm" pulse />
          <Swords className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="agent-p-engraved-text font-display text-[14px] font-bold text-[var(--ink)]">
            {task.isRace
              ? `Live Multi-Agent Race (${task.lanes.length} lanes)`
              : `Running ${task.lanes[0]}`}
          </span>
        </div>

        <div className="owca-recessed-slot flex items-center gap-2 px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--ink-secondary)]">
          <span>{getCorePhaseShort(task.phase)}…</span>
          <span>·</span>
          <span>{formatElapsedSeconds(task.startedAt, nowMs)}</span>
        </div>
      </div>

      {/* 3-stage pipeline */}
      <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
        {CORE_TASK_PHASES.map((phase, idx) => {
          const isDone = idx < currentIdx;
          const isCurrent = idx === currentIdx;
          return (
            <div key={phase} className="inline-flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-[6px] border px-2 py-0.5 ${
                  isCurrent
                    ? 'border-[var(--accent)]/50 bg-[var(--accent-subtle)] font-semibold text-[var(--accent)]'
                    : isDone
                      ? 'border-[var(--ok)]/40 bg-[var(--ok-subtle)] text-[var(--ok)]'
                      : 'border-[var(--border)] bg-[var(--bg-recessed)] text-[var(--muted)]'
                }`}
              >
                <HardwareLed tone={isDone ? 'green' : isCurrent ? 'teal' : 'off'} size="xs" pulse={isCurrent} />
                <span>{idx + 1}.</span>
                <span>{getCorePhaseShort(phase)}</span>
              </span>
              {idx < CORE_TASK_PHASES.length - 1 && (
                <span aria-hidden="true" className="text-[var(--border-strong)]">
                  →
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* Per-lane glowing LED telemetry rails */}
      <div className="space-y-2">
        {task.lanes.map((lane, idx) => {
          const accent = getLaneAccent(idx);
          return (
            <div
              key={lane}
              className="owca-recessed-slot flex items-center gap-2.5 px-3 py-2 font-mono-tabular text-[11px]"
            >
              <span className="inline-flex w-24 shrink-0 items-center gap-1.5 truncate font-semibold text-[var(--ink)]">
                <HardwareLed tone={idx % 2 === 0 ? 'teal' : 'amber'} size="xs" pulse />
                <span className="truncate">{lane}</span>
              </span>
              <div className="owca-led-track relative h-2.5 flex-1" aria-hidden="true">
                <div
                  className="agent-p-race-beacon absolute inset-y-0 left-0 w-[40%] rounded-full"
                  style={{
                    background: `linear-gradient(90deg, transparent 0%, ${accent.stroke} 50%, transparent 100%)`,
                    animationDelay: `${idx * 220}ms`,
                  }}
                />
              </div>
              <span className="shrink-0 text-[10.5px] font-semibold" style={{ color: accent.badgeText }}>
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

  const verdictTone =
    run.winner?.verdict === 'verified'
      ? 'green'
      : run.winner?.verdict === 'rejected'
        ? 'red'
        : 'amber';

  return (
    <div
      data-testid="inline-verified-diff-card"
      className="owca-code-bay overflow-hidden text-[12px]"
    >
      <div className="owca-code-bay-header flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 font-mono-tabular">
          <HardwareLed tone={verdictTone} size="xs" />
          <Trophy className="h-3.5 w-3.5 text-[#38e0dc]" aria-hidden="true" />
          <span className="font-semibold text-[var(--code-ink)]">
            {run.winner?.agent || run.candidates?.[0]?.agent || 'agent_p_core'}
          </span>
          {run.winner?.verdict && (
            <span
              className={
                run.winner.verdict === 'verified'
                  ? 'text-[#52e89d]'
                  : run.winner.verdict === 'rejected'
                    ? 'text-[#ff8585]'
                    : 'text-[#f5b44c]'
              }
            >
              · {run.winner.verdict}
            </span>
          )}
          {hasDiff && (
            <span className="text-[var(--code-muted)]">
              · {stats.files}f{' '}
              <span className="text-[#52e89d]">+{stats.additions}</span>{' '}
              <span className="text-[#ff8585]">-{stats.deletions}</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {hasDiff && (
            <button
              type="button"
              onClick={() => setDiffExpanded((v) => !v)}
              className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[#2d4452] bg-gradient-to-b from-[#253844] to-[#16242d] px-2.5 font-mono-tabular text-[11px] font-medium text-[#d2e6ec] shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.45)] transition-all hover:brightness-110 active:translate-y-[1px] cursor-pointer"
            >
              <FileDiff className="h-3 w-3 text-[#38e0dc]" />
              <span>{diffExpanded ? 'Hide diff' : 'Show diff'}</span>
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
                className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[#2d4452] bg-gradient-to-b from-[#253844] to-[#16242d] px-2.5 font-mono-tabular text-[11px] font-medium text-[#d2e6ec] shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.45)] transition-all hover:brightness-110 active:translate-y-[1px] disabled:opacity-45 cursor-pointer"
              >
                {status === 'checking' ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[#38e0dc]" />
                ) : (
                  <RotateCcw className="h-3 w-3 text-[#38e0dc]" />
                )}
                <span>Undo patch</span>
              </button>
            )
          )}

          {status === 'reverted' && (
            <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[#52e89d]">
              <Check className="h-3 w-3" />
              <span>reverted</span>
            </span>
          )}
        </div>
      </div>

      <div className="space-y-2.5 p-3">
        {/* Candidate summary strip when multi-agent race ran */}
        {run.candidates && run.candidates.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[var(--code-muted)]">
            <span>lanes:</span>
            {run.candidates.map((c, idx) => (
              <span
                key={c.task_id || `${c.agent}-${idx}`}
                className={c.is_winner ? 'font-semibold text-[var(--code-ink)]' : ''}
              >
                {c.agent} ({c.verdict}){idx < run.candidates!.length - 1 ? ' ·' : ''}
              </span>
            ))}
          </div>
        )}

        {undoState?.message && (
          <p
            className={`rounded-lg border px-2.5 py-1.5 font-mono-tabular text-[11px] ${
              status === 'conflict'
                ? 'border-[#ff7b7b]/40 bg-[#ff7b7b]/15 text-[#ffc4c4]'
                : status === 'reverted'
                  ? 'border-[#52e89d]/40 bg-[#52e89d]/15 text-[#b5f5d4]'
                  : 'border-[#253a46] bg-[#0a1218] text-[var(--code-muted)]'
            }`}
          >
            {undoState.message}
          </p>
        )}

        {hasDiff && diffExpanded && (
          <div className="max-h-[280px] overflow-auto">
            <MarkdownPreview content={`\`\`\`diff\n${diffText}\n\`\`\``} />
          </div>
        )}
      </div>
    </div>
  );
}
