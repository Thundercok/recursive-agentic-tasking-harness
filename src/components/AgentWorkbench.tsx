import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  FileCode2,
  History,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Swords,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import type { UseRatCoreReturn } from '../hooks/useRatCore';
import {
  RAT_CORE_LANES,
  formatTokensCompact,
  validateRaceLanes,
  type AgentSubView,
} from '../engine/ratCoreBridge';
import {
  CORE_TASK_PHASES,
  formatElapsedSeconds,
  getCorePhaseIndex,
  getCorePhaseLabel,
  getCorePhaseShort,
  getLaneAccent,
  type ActiveCoreTask,
} from '../engine/raceProgress';
import { MarkdownPreview } from './MarkdownPreview';

interface AgentWorkbenchProps {
  core: UseRatCoreReturn;
  onSaveToNote: (title: string, content: string, tags?: string[]) => void;
  onOpenDiagnostics: () => void;
}

const WORKBENCH_TABS: Array<{
  id: Exclude<AgentSubView, 'runtimes'>;
  label: string;
  icon: typeof Swords;
}> = [
  { id: 'run', label: 'Run & Race', icon: Swords },
  { id: 'history', label: 'Run History & Diffs', icon: History },
  { id: 'evolve', label: 'Evolve', icon: Sparkles },
];

export function AgentWorkbench({
  core,
  onSaveToNote,
  onOpenDiagnostics,
}: AgentWorkbenchProps) {
  const [taskPrompt, setTaskPrompt] = useState('');
  const [raceMode, setRaceMode] = useState(false);
  const [raceLanes, setRaceLanes] = useState<string[]>(['agy-claude', 'ollama']);
  const [formError, setFormError] = useState<string | null>(null);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'verified' | 'low' | 'rejected'>('all');

  const activeTab: Exclude<AgentSubView, 'runtimes'> =
    core.activeSubView === 'runtimes' ? 'run' : core.activeSubView;

  function toggleRaceLane(lane: string) {
    setFormError(null);
    setRaceLanes((prev) =>
      prev.includes(lane) ? prev.filter((item) => item !== lane) : [...prev, lane].slice(0, 4)
    );
  }

  async function handleSubmitCoreTask(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = taskPrompt.trim();
    if (!cleaned) {
      setFormError('Enter a task prompt before running.');
      return;
    }
    if (raceMode) {
      const check = validateRaceLanes(raceLanes);
      if (!check.ok) {
        setFormError(check.error);
        return;
      }
      setFormError(null);
      await core.runCoreTask({ prompt: cleaned, raceAgents: check.lanes });
    } else {
      setFormError(null);
      await core.runCoreTask({ prompt: cleaned, agent: core.pinnedLane });
    }
  }

  const filteredHistory = (core.history?.entries ?? []).filter((entry) => {
    if (historyFilter === 'all') return true;
    return entry.verdict === historyFilter;
  });

  return (
    <div
      data-testid="agent-workbench"
      className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6"
    >
      <div className="mx-auto w-full max-w-4xl space-y-4">
        {/* Workbench Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div className="min-w-0 flex-1">
            <h1 className="font-hand text-[26px] text-[var(--ink)]">
              Agent Workbench
            </h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
              Execute tasks in isolated git worktrees, compare parallel races, inspect verified diffs, and review run history.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 font-mono-tabular text-[11px] text-[var(--muted)]">
            <span className="rat-soft-chip px-2.5 py-0.5 text-[var(--ink-secondary)]">
              lane: <strong className="text-[var(--ink)]">{core.pinnedLane}</strong>
            </span>
            <button
              type="button"
              onClick={onOpenDiagnostics}
              className="text-[var(--accent)] hover:underline cursor-pointer"
            >
              Vitals
            </button>
          </div>
        </div>

        {/* Segmented Sub-view Bar */}
        <div
          role="tablist"
          aria-label="Agent Workbench views"
          className="rat-nav-track inline-flex items-center gap-0.5 p-1"
        >
          {WORKBENCH_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`agent-subtab-${tab.id}`}
                onClick={() => core.setActiveSubView(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 font-hand text-[15.5px] leading-none transition-all whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* TAB 1: RUN & RACE */}
        {activeTab === 'run' && (
          <div data-testid="agent-view-run" className="space-y-4">
            {/* Vivid Live Active Multi-Agent Race / Verification Arena (front-and-center when active) */}
            {core.activeTask && <ActiveRaceArena task={core.activeTask} />}

            <form
              onSubmit={(e) => void handleSubmitCoreTask(e)}
              className="rat-paper-sheet space-y-3.5 rounded-2xl p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[12.5px]">
                  <span className="font-hand text-[18px] leading-none text-[var(--ink)]">
                    Isolated Worktree Execution
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[var(--muted)]">
                    · {raceMode ? `${raceLanes.length} lanes staged` : `lane: ${core.pinnedLane}`}
                  </span>
                </div>

                {/* Clean tactile Parallel --race switch */}
                <label
                  className={`inline-flex cursor-pointer items-center gap-2 rounded-full border-[1.4px] px-3 py-1 text-[12px] transition-all ${
                    raceMode
                      ? 'border-[var(--line)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)] shadow-[0_1.5px_0_rgba(58,49,39,0.1)]'
                      : 'border-[var(--border-ink)] bg-[var(--sticker)] text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--ink)]'
                  }`}
                >
                  <input
                    type="checkbox"
                    data-testid="race-mode-toggle"
                    checked={raceMode}
                    onChange={(e) => {
                      setRaceMode(e.target.checked);
                      setFormError(null);
                    }}
                    className="accent-[var(--accent)]"
                  />
                  <Swords className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                  <span>Parallel --race</span>
                </label>
              </div>

              {raceMode && (
                <div
                  data-testid="race-lane-picker"
                  className="space-y-2.5 border-t border-[var(--border)] pt-3"
                >
                  <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                    <span className="text-[var(--muted)]">Select 2–4 lanes:</span>
                    {RAT_CORE_LANES.map((lane) => {
                      const selectedIdx = raceLanes.indexOf(lane);
                      const selected = selectedIdx >= 0;
                      const accent = getLaneAccent(selected ? selectedIdx : 0);
                      const rt = core.status?.runtimes.find(
                        (r) => r.name === (lane === 'agy-cheap' ? 'agy-gemini' : lane)
                      );
                      return (
                        <button
                          key={lane}
                          type="button"
                          data-testid={`race-lane-${lane}`}
                          aria-pressed={selected}
                          onClick={() => toggleRaceLane(lane)}
                          className={`inline-flex items-center gap-1.5 rounded-full border-[1.4px] px-2.5 py-0.5 font-mono-tabular text-[11px] transition-all cursor-pointer ${
                            selected
                              ? 'border-[var(--line)] font-medium text-[var(--ink)] shadow-[0_1.5px_0_rgba(45,34,54,0.12)]'
                              : 'border-[var(--border)] bg-[var(--sticker)] text-[var(--muted)] hover:border-[var(--border-ink)] hover:text-[var(--ink)]'
                          }`}
                          style={selected ? { backgroundColor: accent.tint } : undefined}
                        >
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 rounded-full border border-[var(--line)]/60"
                            style={{
                              backgroundColor: selected ? accent.dot : 'transparent',
                            }}
                          />
                          <span>
                            {lane}
                            {rt && !rt.available ? ' (off)' : ''}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Staged Race Arena visual preview when idle */}
                  {!core.activeTask && raceLanes.length >= 2 && (
                    <div
                      data-testid="race-staging-preview"
                      className="rounded-xl border border-dashed border-[var(--border-ink)] bg-[var(--bg-surface)]/80 px-3 py-2.5"
                    >
                      <div className="mb-2 flex items-center justify-between font-mono-tabular text-[10.5px] text-[var(--muted)]">
                        <span>Staged worktree race tracks</span>
                        <span>{raceLanes.length} parallel branches · deterministic verify</span>
                      </div>
                      <div className="space-y-1.5">
                        {raceLanes.map((lane, idx) => {
                          const accent = getLaneAccent(idx);
                          return (
                            <div
                              key={lane}
                              className="flex items-center gap-2.5 font-mono-tabular text-[11px]"
                            >
                              <span
                                className="inline-flex w-24 shrink-0 items-center gap-1.5 truncate text-[var(--ink)]"
                                title={lane}
                              >
                                <span
                                  aria-hidden="true"
                                  className="h-2 w-2 shrink-0 rounded-full border border-[var(--line)]"
                                  style={{ backgroundColor: accent.dot }}
                                />
                                <span className="truncate">{lane}</span>
                              </span>
                              <BracketedTrack active={false} strokeColor={accent.stroke} />
                              <span className="shrink-0 text-[10.5px] text-[var(--muted)]">
                                ready
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  type="text"
                  value={taskPrompt}
                  onChange={(e) => setTaskPrompt(e.target.value)}
                  placeholder={
                    raceMode
                      ? 'Describe a coding or analysis task to race across isolated git worktrees…'
                      : 'Describe a task for rat_core (execute_once + deterministic verifier)…'
                  }
                  aria-label="rat_core task prompt"
                  data-testid="core-task-input"
                  className="min-w-0 flex-1 rounded-full border-[1.4px] border-[var(--border-ink)] bg-[var(--bg-elevated)]/55 px-4 py-2 text-[13px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] focus:bg-[var(--sticker)]"
                />
                <button
                  type="submit"
                  disabled={core.runningTask}
                  data-testid="core-run-submit"
                  className="rat-hand-btn rat-hand-btn-primary shrink-0 px-4 py-1.5 font-hand text-[16px] disabled:opacity-50"
                >
                  {core.runningTask ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : raceMode ? (
                    <Swords className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>{raceMode ? 'Start Race' : 'Execute'}</span>
                </button>
              </div>

              {formError && (
                <p className="text-[12px] text-[var(--danger)]" role="alert">
                  {formError}
                </p>
              )}
            </form>

            {/* Latest Run / Race Outcome */}
            {core.lastRun ? (
              <div
                data-testid="core-run-outcome"
                className="rat-paper-sheet space-y-4 rounded-2xl p-4"
              >
                {!core.lastRun.ok ? (
                  <div className="flex items-start gap-2.5 text-[12.5px]">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warn)]" />
                    <div className="space-y-1">
                      <p className="font-medium text-[var(--ink)]">
                        Execution could not start
                      </p>
                      <p className="text-[var(--muted)]">
                        {core.lastRun.reason || 'No active local agent runtime available on PATH.'}
                      </p>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Race candidates matrix */}
                    {core.lastRun.candidates && core.lastRun.candidates.length > 1 && (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {core.lastRun.candidates.map((cand, idx) => {
                          const accent = getLaneAccent(idx);
                          return (
                            <div
                              key={cand.task_id || `${cand.agent}-${idx}`}
                              className={`rounded-2xl border-[1.5px] p-3 text-[12px] ${
                                cand.is_winner
                                  ? 'border-[var(--line)] bg-[var(--accent-subtle)]'
                                  : 'border-[var(--border)] bg-[var(--bg-surface)]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 font-mono-tabular">
                                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink)]">
                                  {cand.is_winner ? (
                                    <SparkleStarGlyph className="h-4 w-4 shrink-0" />
                                  ) : (
                                    <span
                                      aria-hidden="true"
                                      className="h-2.5 w-2.5 rounded-full border border-[var(--line)]"
                                      style={{ backgroundColor: accent.dot }}
                                    />
                                  )}
                                  <span>{cand.agent}</span>
                                  {cand.is_winner && (
                                    <span className="font-hand text-[14px] text-[var(--accent)]">
                                      winner
                                    </span>
                                  )}
                                </span>
                                <VerdictInline verdict={cand.verdict} />
                              </div>
                              <div className="mt-1.5 font-mono-tabular text-[11px] text-[var(--muted)]">
                                exit {cand.exit_code} · {cand.seconds}s
                                {cand.tokens ? ` · ${formatTokensCompact(cand.tokens)} tok` : ''}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Winner / Single Execution Result */}
                    {core.lastRun.winner && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5 font-mono-tabular text-[11.5px]">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-[var(--ink)]">
                              {core.lastRun.winner.agent}
                            </span>
                            <span className="text-[var(--muted)]">·</span>
                            <span className="inline-flex items-center gap-1 text-[var(--ink-secondary)]">
                              <Terminal className="h-3 w-3" />
                              <span>process exit {core.lastRun.winner.exit_code}</span>
                            </span>
                            <span className="text-[var(--muted)]">·</span>
                            <VerdictInline verdict={core.lastRun.winner.verdict} />
                            <span className="text-[var(--muted)]">·</span>
                            <span className="text-[var(--muted)]">
                              {core.lastRun.winner.seconds}s
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              const w = core.lastRun?.winner;
                              if (!w) return;
                              onSaveToNote(
                                `Run ${w.agent} (${w.task_id})`,
                                [
                                  `Verdict: ${w.verdict} · Process exit: ${w.exit_code} · ${w.seconds}s`,
                                  '',
                                  w.response,
                                  ...(w.diff ? ['', '```diff', w.diff, '```'] : []),
                                ].join('\n'),
                                ['rat_core', w.agent]
                              );
                            }}
                            className="inline-flex items-center gap-1 font-sans text-[11.5px] text-[var(--accent)] hover:underline cursor-pointer"
                          >
                            <BookmarkPlus className="h-3.5 w-3.5" />
                            <span>Save to Notes</span>
                          </button>
                        </div>

                        {core.lastRun.winner.unsupported_claims.length > 0 && (
                          <div className="rounded-xl border border-[var(--warn)]/35 bg-[var(--warn-subtle)] px-3 py-2 text-[12px] text-[var(--ink)]">
                            <strong className="font-medium">Verifier flags:</strong>{' '}
                            {core.lastRun.winner.unsupported_claims.join(' · ')}
                          </div>
                        )}

                        {core.lastRun.winner.response && (
                          <MarkdownPreview content={core.lastRun.winner.response} />
                        )}

                        {core.lastRun.winner.diff && (
                          <div className="space-y-1">
                            <div className="font-mono-tabular text-[11px] text-[var(--muted)]">
                              git diff (isolated worktree)
                            </div>
                            <MarkdownPreview
                              content={`\`\`\`diff\n${core.lastRun.winner.diff}\n\`\`\``}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : !core.activeTask ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-ink)] bg-[var(--sticker)]/70 p-5 text-[13px] text-[var(--muted)]">
                No workbench execution yet in this session. Enter a task above to execute inside an isolated{' '}
                <code className="font-mono-tabular text-[11.5px] text-[var(--ink-secondary)]">
                  git worktree
                </code>{' '}
                with deterministic claim verification, or enable{' '}
                <strong className="font-medium text-[var(--ink)]">Parallel --race</strong> to compare multiple lanes side by side.
              </div>
            ) : null}
          </div>
        )}

        {/* TAB 2: RUN HISTORY & CONFINED RAW DIFFS */}
        {activeTab === 'history' && (
          <div data-testid="agent-view-history" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(['all', 'verified', 'low', 'rejected'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setHistoryFilter(status)}
                    className={`rounded-full px-3 py-1 font-mono-tabular text-[11.5px] transition-colors cursor-pointer ${
                      historyFilter === status
                        ? 'bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={core.loadingHistory}
                onClick={() => void core.refreshHistory()}
                className="inline-flex items-center gap-1 text-[12px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${core.loadingHistory ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {filteredHistory.length > 0 ? (
              <div className="overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--sticker)]">
                <table className="w-full border-collapse text-left font-mono-tabular text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--bg-elevated)]/65 text-[11px] text-[var(--muted)]">
                      <th className="px-3.5 py-2 font-medium">Task ID</th>
                      <th className="px-3.5 py-2 font-medium">Agent</th>
                      <th className="px-3.5 py-2 font-medium">Verifier</th>
                      <th className="px-3.5 py-2 text-right font-medium">Time</th>
                      <th className="px-3.5 py-2 text-right font-medium">Tokens</th>
                      <th className="px-3.5 py-2 text-right font-medium">Raw</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {filteredHistory.map((entry) => {
                      const selected = core.selectedRawTaskId === entry.task_id;
                      return (
                        <tr
                          key={`${entry.task_id}-${entry.timestamp}`}
                          className={selected ? 'bg-[var(--accent-subtle)]/55' : ''}
                        >
                          <td className="px-3.5 py-2 text-[var(--ink)]">{entry.task_id}</td>
                          <td className="px-3.5 py-2 text-[var(--ink-secondary)]">{entry.agent}</td>
                          <td className="px-3.5 py-2">
                            <VerdictInline verdict={entry.verdict} />
                          </td>
                          <td className="px-3.5 py-2 text-right text-[var(--muted)]">
                            {entry.seconds}s
                          </td>
                          <td className="px-3.5 py-2 text-right text-[var(--muted)]">
                            {formatTokensCompact(entry.tokens)}
                          </td>
                          <td className="px-3.5 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => void core.inspectRawLog(entry.task_id)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-ink)] px-2.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <FileCode2 className="h-3 w-3" />
                              <span>{selected ? 'Close' : 'Diff'}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="rounded-2xl border border-dashed border-[var(--border-ink)] bg-[var(--sticker)]/70 px-4 py-4 text-[12.5px] text-[var(--muted)]">
                No logged runs in <code className="font-mono-tabular text-[11.5px]">runlog.jsonl</code> match this filter yet.
              </p>
            )}

            {/* Inline Confined Raw Diff & Log Viewer */}
            {core.selectedRawTaskId && (
              <div
                data-testid="raw-log-preview"
                className="rat-paper-sheet space-y-3 rounded-2xl p-4"
              >
                <div className="flex items-center justify-between font-mono-tabular text-[12px]">
                  <span className="font-medium text-[var(--ink)]">
                    Raw log · {core.selectedRawTaskId}
                  </span>
                  <button
                    type="button"
                    onClick={core.clearRawLog}
                    aria-label="Close raw log preview"
                    className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {core.loadingRaw ? (
                  <div className="flex items-center gap-2 text-[12px] text-[var(--muted)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Reading raw log…</span>
                  </div>
                ) : core.rawPreview?.ok ? (
                  <div className="space-y-3">
                    <div className="font-mono-tabular text-[11.5px] text-[var(--muted)]">
                      {core.rawPreview.agent} · exit {core.rawPreview.exit_code} · verifier{' '}
                      {core.rawPreview.verdict}
                    </div>
                    {core.rawPreview.diff && (
                      <MarkdownPreview
                        content={`\`\`\`diff\n${core.rawPreview.diff}\n\`\`\``}
                      />
                    )}
                    {core.rawPreview.stdout && (
                      <pre className="max-h-56 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--bg-code)] p-3 font-mono-tabular text-[11.5px] text-[var(--ink-secondary)]">
                        {core.rawPreview.stdout}
                      </pre>
                    )}
                    {core.rawPreview.stderr && (
                      <pre className="max-h-40 overflow-auto rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-subtle)] p-3 font-mono-tabular text-[11.5px] text-[var(--danger)]">
                        {core.rawPreview.stderr}
                      </pre>
                    )}
                  </div>
                ) : (
                  <p className="text-[12px] text-[var(--warn)]">
                    {core.rawPreview?.error || 'Raw log file not found for this task.'}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: EVOLVE DIAGNOSTICS */}
        {activeTab === 'evolve' && (
          <div data-testid="agent-view-evolve" className="space-y-4">
            <div className="rat-paper-sheet flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
              <div className="space-y-0.5">
                <h2 className="font-hand text-[20px] text-[var(--ink)]">
                  Evolve Analysis
                </h2>
                <p className="font-mono-tabular text-[11.5px] text-[var(--muted)]">
                  {core.evolve?.total_runs ?? 0} runs · {core.evolve?.corrected_count ?? 0} corrections ·{' '}
                  {core.evolve?.wasted_cloud_count ?? 0} wasted cloud turns
                </p>
              </div>
              <button
                type="button"
                data-testid="evolve-propose-btn"
                disabled={core.draftingProposal}
                onClick={() => void core.draftEvolveProposal()}
                className="rat-hand-btn rat-hand-btn-primary shrink-0 px-4 py-1.5 font-hand text-[15.5px] disabled:opacity-50"
              >
                {core.draftingProposal ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>Draft Proposal (Ollama · 0 quota)</span>
              </button>
            </div>

            {core.evolve && core.evolve.by_agent.length > 0 && (
              <div className="overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--sticker)]">
                <table className="w-full border-collapse text-left font-mono-tabular text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--bg-elevated)]/65 text-[11px] text-[var(--muted)]">
                      <th className="px-3.5 py-2 font-medium">Agent</th>
                      <th className="px-3.5 py-2 text-right font-medium">Runs</th>
                      <th className="px-3.5 py-2 text-right font-medium">Verified</th>
                      <th className="px-3.5 py-2 text-right font-medium">Rejected</th>
                      <th className="px-3.5 py-2 text-right font-medium">Avg time</th>
                      <th className="px-3.5 py-2 text-right font-medium">Avg tokens</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {core.evolve.by_agent.map((st) => (
                      <tr key={st.agent}>
                        <td className="px-3.5 py-2 font-medium text-[var(--ink)]">{st.agent}</td>
                        <td className="px-3.5 py-2 text-right">{st.runs}</td>
                        <td className="px-3.5 py-2 text-right text-[var(--ok)]">
                          {st.verified_pct}%
                        </td>
                        <td className="px-3.5 py-2 text-right text-[var(--danger)]">
                          {st.rejected}
                        </td>
                        <td className="px-3.5 py-2 text-right text-[var(--muted)]">
                          {st.avg_seconds}s
                        </td>
                        <td className="px-3.5 py-2 text-right text-[var(--muted)]">
                          {formatTokensCompact(st.avg_tokens)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {core.evolve && core.evolve.recommendations.length > 0 && (
              <div className="rat-paper-sheet space-y-2 rounded-2xl p-4">
                <h3 className="text-[12px] font-medium text-[var(--muted)]">Recommendations</h3>
                <ul className="list-disc space-y-1.5 pl-4 text-[13px] leading-relaxed text-[var(--ink)]">
                  {core.evolve.recommendations.map((rec, idx) => (
                    <li key={idx}>{rec}</li>
                  ))}
                </ul>
              </div>
            )}

            {core.lastProposal && (
              <div className="rat-paper-sheet space-y-2 rounded-2xl p-4 text-[12.5px]">
                {core.lastProposal.ok && core.lastProposal.content ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-[11.5px] text-[var(--ok)]">
                        Proposal saved: {core.lastProposal.proposal_path}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onSaveToNote(
                            `Evolve: ${core.lastProposal?.proposal_path || 'proposal'}`,
                            core.lastProposal?.content || '',
                            ['Evolve', 'rat_core']
                          )
                        }
                        className="inline-flex items-center gap-1 text-[12px] text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        <BookmarkPlus className="h-3.5 w-3.5" />
                        <span>Save to Notes</span>
                      </button>
                    </div>
                    <MarkdownPreview content={core.lastProposal.content} />
                  </>
                ) : (
                  <p className="text-[var(--warn)]">
                    {core.lastProposal.reason || 'Ollama is not available on PATH.'}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Vivid real-time Multi-Agent Race & Verification Arena
 * Renders hand-drawn wavy-to-dotted racing lanes and live deterministic verification stages
 */
function ActiveRaceArena({ task }: { task: ActiveCoreTask }) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [task.startedAt]);

  const currentIdx = getCorePhaseIndex(task.phase);

  return (
    <section
      data-testid="active-race-tracker"
      aria-live="polite"
      className="rat-paper-sheet workspace-fade-in space-y-3.5 rounded-2xl border-[1.6px] border-[var(--line)] p-4"
    >
      {/* Top Banner: Pulsing Verification Beacon + Stage + Live Elapsed Timer */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center">
            <span
              aria-hidden="true"
              className="rat-verify-ripple absolute inset-0 rounded-full bg-[var(--accent)]"
            />
            <span
              aria-hidden="true"
              className="relative h-2.5 w-2.5 rounded-full border-[1.4px] border-[var(--line)] bg-[var(--marigold)]"
            />
          </span>

          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-hand text-[20px] text-[var(--ink)]">
                {task.isRace
                  ? `Live Multi-Agent Race (${task.lanes.length} lanes)`
                  : `Live Worktree Run (${task.lanes[0]})`}
              </span>
              <span className="rounded-full border border-[var(--line)]/65 bg-[var(--accent-subtle)] px-2.5 py-0.5 font-mono-tabular text-[10.5px] font-medium text-[var(--ink)]">
                {getCorePhaseLabel(task.phase, task.isRace)}…
              </span>
            </div>
            <p className="max-w-[52ch] truncate text-[12px] text-[var(--ink-secondary)]">
              “{task.prompt}”
            </p>
          </div>
        </div>

        <div className="rat-soft-chip flex items-center gap-1.5 px-2.5 py-0.5 font-mono-tabular text-[11.5px] font-medium text-[var(--ink)]">
          <SparkleStarGlyph className="h-3.5 w-3.5" />
          <span>{formatElapsedSeconds(task.startedAt, nowMs)}</span>
        </div>
      </div>

      {/* Deterministic 3-stage Verification Pipeline (rat desk horizontal flow) */}
      <div className="flex flex-wrap items-center justify-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2.5 font-mono-tabular text-[11px]">
        {CORE_TASK_PHASES.map((phase, idx) => {
          const isDone = idx < currentIdx;
          const isCurrent = idx === currentIdx;
          return (
            <div key={phase} className="inline-flex items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 transition-colors ${
                  isCurrent
                    ? 'border-[var(--line)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                    : isDone
                      ? 'border-[var(--ok)]/45 bg-[var(--ok-subtle)] text-[var(--ok)]'
                      : 'border-[var(--border)] bg-[var(--sticker)] text-[var(--muted)]'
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

      {/* Vivid Per-Lane Racing Tracks (bracketed wavy-to-dotted rails) */}
      <div className="space-y-2">
        {task.lanes.map((lane, idx) => {
          const accent = getLaneAccent(idx);
          return (
            <div
              key={lane}
              data-testid={`active-race-lane-${lane}`}
              className="flex flex-wrap items-center gap-2.5 rounded-xl border border-[var(--border-ink)] bg-[var(--bg-surface)] px-3 py-2 font-mono-tabular text-[11.5px]"
            >
              <span className="inline-flex w-28 shrink-0 items-center gap-1.5 font-medium text-[var(--ink)]">
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--line)]/75"
                  style={{ backgroundColor: accent.dot }}
                />
                <span className="truncate">{lane}</span>
              </span>

              <BracketedTrack
                active
                strokeColor={accent.stroke}
                delayMs={idx * 240}
              />

              <span
                className="shrink-0 text-[11px] font-medium"
                style={{ color: accent.badgeText }}
              >
                {getCorePhaseShort(task.phase)}…
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Bracketed hand-drawn wavy-to-dotted progress track inspired by indie tactile instruments
 * Uses compositor-safe stroke & transform animations while active
 */
function BracketedTrack({
  active,
  strokeColor,
  delayMs = 0,
}: {
  active: boolean;
  strokeColor: string;
  delayMs?: number;
}) {
  return (
    <div className="relative flex min-w-[120px] flex-1 items-center gap-1" aria-hidden="true">
      <span className="font-mono-tabular text-[13px] font-bold leading-none text-[var(--line)]">
        [
      </span>
      <div className="relative h-4 flex-1 overflow-hidden">
        <svg
          viewBox="0 0 180 16"
          preserveAspectRatio="none"
          className="h-full w-full"
          fill="none"
        >
          {/* Dotted baseline across the full track */}
          <line
            x1="4"
            y1="8"
            x2="176"
            y2="8"
            stroke="var(--border-ink)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray="2 7"
          />
          {active && (
            <path
              d="M 4 8 Q 14 2, 24 8 T 44 8 T 64 8 T 84 8 T 104 8 T 124 8 T 144 8 T 164 8 T 176 8"
              stroke={strokeColor}
              strokeWidth="2.4"
              strokeLinecap="round"
              className="rat-wave-flow"
              style={{ animationDelay: `${delayMs}ms` }}
            />
          )}
        </svg>

        {/* Traveling hand-inked bead when actively racing/verifying */}
        {active && (
          <div
            className="rat-race-beacon pointer-events-none absolute inset-y-0 left-2 right-8 flex items-center"
            style={{ animationDelay: `${delayMs}ms` }}
          >
            <span
              className="h-3 w-3 rounded-full border-[1.6px] border-[var(--line)] shadow-xs"
              style={{ backgroundColor: strokeColor }}
            />
          </div>
        )}
      </div>
      <span className="font-mono-tabular text-[13px] font-bold leading-none text-[var(--line)]">
        ]
      </span>
    </div>
  );
}

/** Tiny hand-drawn 4-point storybook star / winner mark */
function SparkleStarGlyph({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M10 2 L12.2 7.5 L18 10 L12.2 12.5 L10 18 L7.8 12.5 L2 10 L7.8 7.5 Z"
        fill="var(--marigold)"
        stroke="var(--line)"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="10" cy="10" r="1.7" fill="var(--sticker)" />
    </svg>
  );
}

function VerdictInline({ verdict }: { verdict: string }) {
  if (verdict === 'verified') {
    return (
      <span className="inline-flex items-center gap-1 text-[var(--ok)]">
        <CheckCircle2 className="h-3.5 w-3.5" />
        <span>verified</span>
      </span>
    );
  }
  if (verdict === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1 text-[var(--danger)]">
        <XCircle className="h-3.5 w-3.5" />
        <span>rejected</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[var(--warn)]">
      <AlertTriangle className="h-3.5 w-3.5" />
      <span>low</span>
    </span>
  );
}
