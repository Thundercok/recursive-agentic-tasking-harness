import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  History,
  Loader2,
  Play,
  RefreshCw,
  Scissors,
  ShieldCheck,
  ShieldX,
  Sparkles,
  Swords,
  XCircle,
} from 'lucide-react';
import {
  RAT_CORE_LANES,
  formatQuotaCompact,
  formatTokensCompact,
  mapVitalsLevelToHealth,
  validateRaceLanes,
  type AgentSubView,
  type RatCoreLaneSelection,
} from '../engine/ratCoreBridge';
import { formatVerifierLabel } from '../engine/caseContract';
import type { UseRatCoreReturn } from '../hooks/useRatCore';
import { MarkdownPreview } from './MarkdownPreview';

interface AgentWorkbenchProps {
  core: UseRatCoreReturn;
  onSaveNote: (title: string, content: string, tags?: string[]) => void;
  children?: React.ReactNode;
}

const SUB_VIEWS: Array<{ id: AgentSubView; label: string; icon: typeof Cpu }> = [
  { id: 'run', label: 'Run & Race', icon: Swords },
  { id: 'runtimes', label: 'Runtimes & Vitals', icon: Activity },
  { id: 'history', label: 'History', icon: History },
  { id: 'evolve', label: 'Evolve', icon: Sparkles },
];

function VerdictInline({ status }: { status: 'verified' | 'low' | 'rejected' }) {
  const cls =
    status === 'verified'
      ? 'text-[var(--ok)]'
      : status === 'rejected'
        ? 'text-[var(--danger)]'
        : 'text-[var(--warn)]';
  return (
    <span className={`inline-flex items-center gap-1 font-mono-tabular text-[11px] font-medium ${cls}`}>
      {status === 'verified' ? (
        <ShieldCheck className="h-3 w-3" />
      ) : status === 'rejected' ? (
        <ShieldX className="h-3 w-3" />
      ) : (
        <AlertTriangle className="h-3 w-3" />
      )}
      <span>{formatVerifierLabel(status)}</span>
    </span>
  );
}

export function AgentWorkbench({ core, onSaveNote, children }: AgentWorkbenchProps) {
  const [raceMode, setRaceMode] = useState(false);
  const [raceLanes, setRaceLanes] = useState<string[]>(['agy-claude', 'ollama']);
  const [taskPrompt, setTaskPrompt] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());

  function markSaved(key: string, title: string, content: string, tags: string[]) {
    onSaveNote(title, content, tags);
    setSavedKeys((prev) => new Set(prev).add(key));
  }

  function toggleRaceLane(lane: string) {
    setFormError(null);
    setRaceLanes((prev) =>
      prev.includes(lane) ? prev.filter((item) => item !== lane) : [...prev, lane]
    );
  }

  async function handleSubmitCoreTask(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = taskPrompt.trim();
    if (!cleaned) {
      setFormError('Nhập yêu cầu trước khi chạy.');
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

  return (
    <div data-testid="agent-workbench" className="space-y-3 font-sans">
      {/* Compact single-row segmented sub-view bar */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] pb-2">
        <div
          role="tablist"
          aria-label="Chế độ rat_core"
          className="flex flex-wrap items-center gap-1"
        >
          {SUB_VIEWS.map((view) => {
            const Icon = view.icon;
            const active = core.activeSubView === view.id;
            return (
              <button
                key={view.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`agent-subtab-${view.id}`}
                onClick={() => core.setActiveSubView(view.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] transition-colors ${
                  active
                    ? 'bg-[var(--accent)] font-medium text-[var(--accent-fg)]'
                    : 'text-[var(--muted)] hover:bg-[color-mix(in_srgb,var(--paper-alt)_70%,transparent)] hover:text-[var(--ink)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{view.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Sub-view 1: Run & Race */}
      {core.activeSubView === 'run' && (
        <div data-testid="agent-view-run" className="space-y-3">
          {/* Existing ExtensionHost action card (from composer agent: / @claude triggers) */}
          {children}

          {/* Direct rat_core Execute / Multi-Agent Race Runner */}
          <form
            onSubmit={(e) => void handleSubmitCoreTask(e)}
            className="space-y-2 border-t border-[var(--hairline)] pt-2.5 first:border-t-0 first:pt-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11.5px]">
                <span className="font-medium text-[var(--ink)]">Chạy trên worktree độc lập</span>
                <span className="font-mono-tabular text-[10.5px] text-[var(--muted)]">
                  · lane: {raceMode ? `${raceLanes.length} agents` : core.pinnedLane}
                </span>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)]">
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
                <span>--race song song</span>
              </label>
            </div>

            {raceMode && (
              <div
                data-testid="race-lane-picker"
                className="flex flex-wrap items-center gap-1.5 text-[11px]"
              >
                <span className="text-[var(--muted)]">Chọn 2–4 lane:</span>
                {RAT_CORE_LANES.map((lane) => {
                  const selected = raceLanes.includes(lane);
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
                      className={`cursor-pointer rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] transition-colors ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'border-[var(--hairline)] text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {lane}
                      {rt && !rt.available ? ' (off)' : ''}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={taskPrompt}
                onChange={(e) => setTaskPrompt(e.target.value)}
                placeholder={
                  raceMode
                    ? 'Nhập tác vụ để race trên các git worktree độc lập…'
                    : 'Nhập tác vụ để chạy rat_core (execute_once + verifier)…'
                }
                aria-label="Yêu cầu chạy rat_core"
                data-testid="core-task-input"
                className="min-w-0 flex-1 rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] px-3 py-1.5 text-[12.5px] text-[var(--ink)] outline-none placeholder:text-[var(--muted)] focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={core.runningTask}
                data-testid="core-run-submit"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {core.runningTask ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : raceMode ? (
                  <Swords className="h-3.5 w-3.5" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                <span>{raceMode ? 'Race' : 'Chạy'}</span>
              </button>
            </div>

            {formError && (
              <p className="text-[11.5px] text-[var(--danger)]" role="alert">
                {formError}
              </p>
            )}
          </form>

          {/* Latest rat_core Run / Race Result */}
          {core.lastRun && (
            <div
              data-testid="core-run-result"
              className="space-y-2 border-t border-[var(--hairline)] pt-2.5"
            >
              {!core.lastRun.ok ? (
                <div className="rounded-xl border border-[color-mix(in_srgb,var(--warn)_40%,transparent)] bg-[color-mix(in_srgb,var(--warn)_8%,var(--sticker))] px-3 py-2 text-[12px] text-[var(--ink)]">
                  <span className="font-medium text-[var(--warn)]">Không thể thực thi: </span>
                  <span>{core.lastRun.reason || 'Chưa có agent CLI sẵn sàng trên PATH.'}</span>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px] text-[var(--muted)]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-[var(--ink)]">
                        {core.lastRun.mode === 'race' ? 'Race winner:' : 'Agent:'}{' '}
                        {core.lastRun.winner?.agent}
                      </span>
                      {core.lastRun.winner && (
                        <>
                          <span aria-hidden="true">·</span>
                          <VerdictInline status={core.lastRun.winner.verdict} />
                          <span aria-hidden="true">·</span>
                          <span>{core.lastRun.winner.seconds}s</span>
                          {core.lastRun.winner.tokens ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{formatTokensCompact(core.lastRun.winner.tokens)} tok</span>
                            </>
                          ) : null}
                        </>
                      )}
                    </div>
                    {core.lastRun.winner && (
                      <button
                        type="button"
                        onClick={() => {
                          const w = core.lastRun?.winner;
                          if (!w) return;
                          markSaved(
                            `run-${w.task_id}`,
                            `Agent ${w.agent}: ${w.task_id}`,
                            `${w.response}\n${w.diff ? `\n\`\`\`diff\n${w.diff}\n\`\`\`` : ''}`,
                            ['Agent', w.agent]
                          );
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
                      >
                        {savedKeys.has(`run-${core.lastRun.winner.task_id}`) ? (
                          <Check className="h-3 w-3 text-[var(--ok)]" />
                        ) : (
                          <BookmarkPlus className="h-3 w-3" />
                        )}
                        <span>
                          {savedKeys.has(`run-${core.lastRun.winner.task_id}`)
                            ? 'đã lưu sổ tay'
                            : 'lưu sổ tay'}
                        </span>
                      </button>
                    )}
                  </div>

                  {/* Race comparison table when >= 2 candidates */}
                  {core.lastRun.candidates && core.lastRun.candidates.length > 1 && (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left font-mono-tabular text-[11px]">
                        <thead>
                          <tr className="border-b border-[var(--hairline)] text-[var(--muted)]">
                            <th className="py-1 pr-3 font-medium">Agent</th>
                            <th className="py-1 pr-3 font-medium">Verdict</th>
                            <th className="py-1 pr-3 font-medium">Exit</th>
                            <th className="py-1 pr-3 font-medium">Time</th>
                            <th className="py-1 font-medium">Tokens</th>
                          </tr>
                        </thead>
                        <tbody>
                          {core.lastRun.candidates.map((cand) => (
                            <tr
                              key={cand.task_id}
                              className="border-b border-[var(--hairline)] last:border-b-0"
                            >
                              <td className="py-1 pr-3 font-medium text-[var(--ink)]">
                                {cand.is_winner ? '★ ' : ''}
                                {cand.agent}
                              </td>
                              <td className="py-1 pr-3">
                                <VerdictInline status={cand.verdict} />
                              </td>
                              <td className="py-1 pr-3">{cand.exit_code}</td>
                              <td className="py-1 pr-3">{cand.seconds}s</td>
                              <td className="py-1">{formatTokensCompact(cand.tokens)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {core.lastRun.winner?.response && (
                    <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-[var(--ink)]">
                      {core.lastRun.winner.response}
                    </p>
                  )}

                  {core.lastRun.winner?.diff && (
                    <pre className="max-h-[180px] overflow-auto rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] p-2.5 font-mono-tabular text-[11px] leading-snug text-[var(--ink)]">
                      {core.lastRun.winner.diff}
                    </pre>
                  )}
                </>
              )}
            </div>
          )}

          {/* Handoff summary panel when triggered */}
          {core.lastHandoff && (
            <div
              data-testid="core-handoff-result"
              className="space-y-2 border-t border-[var(--hairline)] pt-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px] text-[var(--muted)]">
                <span className="font-medium text-[var(--ink)]">
                  /handoff {core.lastHandoff.ok ? `→ ${core.lastHandoff.new_chat_id || 'mới'}` : 'lỗi'}
                </span>
                {core.lastHandoff.ok && (
                  <div className="flex items-center gap-2">
                    <span>
                      {formatTokensCompact(core.lastHandoff.tokens_before)} →{' '}
                      {formatTokensCompact(core.lastHandoff.tokens_after)} tok
                      {core.lastHandoff.used_ollama ? ' · ollama' : ' · deterministic'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        markSaved(
                          `handoff-${core.lastHandoff?.new_chat_id || 'latest'}`,
                          `Handoff ${core.lastHandoff?.new_chat_id || ''}`.trim(),
                          core.lastHandoff?.summary || '',
                          ['Handoff']
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1 text-[var(--accent)] hover:underline"
                    >
                      <BookmarkPlus className="h-3 w-3" />
                      <span>lưu sổ tay</span>
                    </button>
                  </div>
                )}
              </div>
              <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--ink)]">
                {core.lastHandoff.ok
                  ? core.lastHandoff.summary
                  : core.lastHandoff.reason || 'Chưa tạo được bản bàn giao.'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Sub-view 2: Runtimes, Quotas & Session Vitals */}
      {core.activeSubView === 'runtimes' && (
        <div data-testid="agent-view-runtimes" className="space-y-3.5">
          {/* Runtime table */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
              <span className="font-medium text-[var(--ink)]">Agent Runtimes & Quotas</span>
              <span className="font-mono-tabular text-[10.5px] text-[var(--muted)]">
                {core.status?.route
                  ? `auto → ${core.status.route.agent} · ${core.status.local_model}`
                  : core.status?.available
                    ? `auto-triage ${core.status.auto_triage ? 'on' : 'off'} · ${core.status.local_model}`
                    : core.status?.reason || 'đang kiểm tra…'}
              </span>
            </div>

            {core.status?.runtimes && core.status.runtimes.length > 0 ? (
              <div className="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
                {core.status.runtimes.map((rt) => {
                  const isPinned = core.pinnedLane === rt.name;
                  const pct =
                    rt.quota_source === 'unlimited'
                      ? 100
                      : typeof rt.d7_rem === 'number'
                        ? Math.max(0, Math.min(100, rt.d7_rem))
                        : typeof rt.h5_rem === 'number'
                          ? Math.max(0, Math.min(100, rt.h5_rem))
                          : null;
                  const barTone =
                    pct !== null && pct < 15
                      ? 'bg-[var(--danger)]'
                      : pct !== null && pct < 40
                        ? 'bg-[var(--warn)]'
                        : 'bg-[var(--ok)]';

                  return (
                    <div
                      key={rt.name}
                      data-testid={`runtime-row-${rt.name}`}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12px]"
                    >
                      <div className="flex min-w-[140px] items-center gap-2">
                        <span
                          className={`inline-block h-2 w-2 rounded-full ${
                            !rt.available
                              ? 'bg-[var(--muted)] opacity-40'
                              : rt.healthy
                                ? 'bg-[var(--ok)]'
                                : 'bg-[var(--warn)]'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="font-mono-tabular font-medium text-[var(--ink)]">
                          {rt.name}
                        </span>
                        <span className="font-mono-tabular text-[10.5px] text-[var(--muted)]">
                          {!rt.available ? 'off' : rt.healthy ? 'ready' : 'limited'}
                        </span>
                      </div>

                      <div className="flex flex-1 items-center gap-2.5 sm:justify-end">
                        {pct !== null && rt.available && (
                          <div
                            className="h-1.5 w-20 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--line)_14%,transparent)]"
                            aria-hidden="true"
                          >
                            <div className={`h-full rounded-full ${barTone}`} style={{ width: `${pct}%` }} />
                          </div>
                        )}
                        <span className="min-w-[92px] text-right font-mono-tabular text-[11px] text-[var(--muted)]">
                          {formatQuotaCompact(rt)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            core.setPinnedLane(
                              isPinned ? 'auto' : (rt.name as RatCoreLaneSelection)
                            )
                          }
                          className={`cursor-pointer rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] transition-colors ${
                            isPinned
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                              : 'border-[var(--hairline)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {isPinned ? 'pinned' : 'pin'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="py-3 text-[12px] text-[var(--muted)]">
                {core.loadingStatus
                  ? 'Đang dò các agent CLI trên máy…'
                  : 'Chưa kết nối được rat_core hoặc chưa cài CLI (agy / claude / gemini / ollama).'}
              </p>
            )}
          </div>

          {/* Session Vitals (Claude Code & Antigravity) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11.5px] font-medium text-[var(--ink)]">
                Session Vitals (Claude Code & Antigravity)
              </span>
              <button
                type="button"
                data-testid="vitals-handoff-btn"
                disabled={core.runningHandoff}
                onClick={() => {
                  core.setActiveSubView('run');
                  void core.runHandoff();
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--hairline)] px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--ink)] transition-colors hover:border-[var(--accent)] disabled:opacity-50"
              >
                {core.runningHandoff ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Scissors className="h-3 w-3 text-[var(--accent)]" />
                )}
                <span>Chạy /handoff</span>
              </button>
            </div>

            {core.vitals?.sessions && core.vitals.sessions.length > 0 ? (
              <div className="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
                {core.vitals.sessions.map((s) => {
                  const health = mapVitalsLevelToHealth(s.level);
                  const tone =
                    health === 'rot'
                      ? 'text-[var(--danger)]'
                      : health === 'drifting'
                        ? 'text-[var(--warn)]'
                        : 'text-[var(--ok)]';
                  const barTone =
                    health === 'rot'
                      ? 'bg-[var(--danger)]'
                      : health === 'drifting'
                        ? 'bg-[var(--warn)]'
                        : 'bg-[var(--ok)]';
                  return (
                    <div key={s.source} className="space-y-1.5 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11.5px]">
                        <div className="flex items-center gap-1.5">
                          {health === 'rot' ? (
                            <XCircle className={`h-3.5 w-3.5 ${tone}`} />
                          ) : health === 'drifting' ? (
                            <AlertTriangle className={`h-3.5 w-3.5 ${tone}`} />
                          ) : (
                            <CheckCircle2 className={`h-3.5 w-3.5 ${tone}`} />
                          )}
                          <span className="font-medium text-[var(--ink)]">
                            {s.source === 'claude' ? 'Claude Code' : 'Antigravity'}
                          </span>
                          <span className={`font-medium ${tone}`}>{health}</span>
                        </div>
                        <span className="text-[var(--muted)]">
                          còn {Math.round(s.remaining_pct)}% · {formatTokensCompact(s.context_tokens)}/
                          {formatTokensCompact(s.context_limit)} · comp {s.compactions} · fix{' '}
                          {s.corrections}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--line)_14%,transparent)]">
                        <div
                          className={`h-full rounded-full transition-all ${barTone}`}
                          style={{ width: `${Math.max(2, Math.min(100, s.remaining_pct))}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] px-3 py-2 text-[12px] text-[var(--muted)]">
                Chưa phát hiện nhật ký phiên Claude Code (<code className="font-mono-tabular">~/.claude/projects</code>) hoặc Antigravity trên máy này.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Sub-view 3: Run History & Inline Raw Diff Viewer */}
      {core.activeSubView === 'history' && (
        <div data-testid="agent-view-history" className="space-y-2.5">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-medium text-[var(--ink)]">
              Lịch sử chạy (runlog.jsonl · {core.history?.entries.length ?? 0})
            </span>
            <button
              type="button"
              onClick={() => void core.refreshHistory()}
              disabled={core.loadingHistory}
              className="inline-flex cursor-pointer items-center gap-1 font-mono-tabular text-[11px] text-[var(--accent)] hover:underline"
            >
              <RefreshCw className={`h-3 w-3 ${core.loadingHistory ? 'animate-spin' : ''}`} />
              <span>làm mới</span>
            </button>
          </div>

          {core.loadingHistory && !core.history ? (
            <p className="py-4 text-center text-[12px] text-[var(--muted)]">
              Đang tải runlog.jsonl…
            </p>
          ) : core.history && core.history.entries.length > 0 ? (
            <div className="max-h-[240px] overflow-auto border-y border-[var(--hairline)]">
              <table className="w-full border-collapse text-left font-mono-tabular text-[11px]">
                <thead>
                  <tr className="border-b border-[var(--hairline)] text-[var(--muted)]">
                    <th className="py-1.5 pr-2 font-medium">Task</th>
                    <th className="py-1.5 pr-2 font-medium">Agent</th>
                    <th className="py-1.5 pr-2 font-medium">Verdict</th>
                    <th className="py-1.5 pr-2 font-medium">Time</th>
                    <th className="py-1.5 font-medium">Tokens</th>
                  </tr>
                </thead>
                <tbody>
                  {core.history.entries.map((entry) => {
                    const isSelected = core.selectedRawTaskId === entry.task_id;
                    return (
                      <tr
                        key={`${entry.task_id}-${entry.timestamp}`}
                        className={`border-b border-[var(--hairline)] last:border-b-0 ${
                          isSelected ? 'bg-[color-mix(in_srgb,var(--accent)_9%,transparent)]' : ''
                        }`}
                      >
                        <td className="py-1.5 pr-2">
                          <button
                            type="button"
                            onClick={() => void core.inspectRawLog(entry.task_id)}
                            className="inline-flex cursor-pointer items-center gap-1 text-left text-[var(--ink)] hover:text-[var(--accent)]"
                          >
                            {isSelected ? (
                              <ChevronDown className="h-3 w-3 shrink-0" />
                            ) : (
                              <ChevronRight className="h-3 w-3 shrink-0" />
                            )}
                            <span className="max-w-[155px] truncate">{entry.task_id}</span>
                          </button>
                        </td>
                        <td className="py-1.5 pr-2 text-[var(--ink)]">{entry.agent}</td>
                        <td className="py-1.5 pr-2">
                          <VerdictInline status={entry.verdict} />
                        </td>
                        <td className="py-1.5 pr-2 text-[var(--muted)]">{entry.seconds}s</td>
                        <td className="py-1.5 text-[var(--muted)]">
                          {formatTokensCompact(entry.tokens)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] px-3 py-3 text-[12px] text-[var(--muted)]">
              Chưa có lượt chạy nào trong <code className="font-mono-tabular">runlog.jsonl</code>. Hãy chạy một tác vụ ở tab <strong>Run &amp; Race</strong> hoặc từ CLI <code className="font-mono-tabular">wakeup</code>.
            </p>
          )}

          {/* Inline Raw Log / Diff Preview */}
          {core.selectedRawTaskId && (
            <div
              data-testid="history-raw-preview"
              className="space-y-2 rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] p-3"
            >
              <div className="flex items-center justify-between gap-2 font-mono-tabular text-[11px]">
                <span className="font-medium text-[var(--ink)]">
                  Raw artifact: {core.selectedRawTaskId}
                </span>
                <div className="flex items-center gap-2">
                  {core.rawPreview?.ok && (
                    <button
                      type="button"
                      onClick={() =>
                        markSaved(
                          `raw-${core.selectedRawTaskId}`,
                          `Run ${core.selectedRawTaskId}`,
                          [
                            `Agent: ${core.rawPreview?.agent} (${core.rawPreview?.verdict})`,
                            core.rawPreview?.task ? `\n### Task\n${core.rawPreview.task}` : '',
                            core.rawPreview?.diff ? `\n### Diff\n\`\`\`diff\n${core.rawPreview.diff}\n\`\`\`` : '',
                            core.rawPreview?.stdout ? `\n### Output\n${core.rawPreview.stdout.slice(0, 2000)}` : '',
                          ]
                            .filter(Boolean)
                            .join('\n'),
                          ['RunLog']
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1 text-[var(--accent)] hover:underline"
                    >
                      <BookmarkPlus className="h-3 w-3" />
                      <span>lưu sổ tay</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={core.clearRawLog}
                    className="cursor-pointer text-[var(--muted)] hover:text-[var(--ink)]"
                  >
                    đóng
                  </button>
                </div>
              </div>

              {core.loadingRaw ? (
                <p className="text-[11.5px] text-[var(--muted)]">Đang đọc raw log…</p>
              ) : core.rawPreview?.ok ? (
                <div className="space-y-2">
                  {core.rawPreview.task && (
                    <p className="text-[11.5px] text-[var(--muted)]">{core.rawPreview.task}</p>
                  )}
                  {core.rawPreview.diff ? (
                    <pre className="max-h-[180px] overflow-auto rounded-lg border border-[var(--hairline)] bg-[var(--paper)] p-2 font-mono-tabular text-[10.5px] leading-snug text-[var(--ink)]">
                      {core.rawPreview.diff}
                    </pre>
                  ) : (
                    <pre className="max-h-[160px] overflow-auto rounded-lg border border-[var(--hairline)] bg-[var(--paper)] p-2 font-mono-tabular text-[10.5px] leading-snug text-[var(--ink)]">
                      {core.rawPreview.stdout || '(không có diff hoặc stdout)'}
                    </pre>
                  )}
                </div>
              ) : (
                <p className="text-[11.5px] text-[var(--warn)]">
                  {core.rawPreview?.error || 'Không tìm thấy tệp raw log tương ứng.'}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Sub-view 4: Evolve Diagnostics & Local Ollama Proposal */}
      {core.activeSubView === 'evolve' && (
        <div data-testid="agent-view-evolve" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 font-mono-tabular text-[11px] text-[var(--muted)]">
              <span className="font-sans text-[12px] font-medium text-[var(--ink)]">
                Evolve
              </span>{' '}
              · {core.evolve?.total_runs ?? 0} runs · {core.evolve?.corrected_count ?? 0} corr ·{' '}
              {core.evolve?.wasted_cloud_count ?? 0} wasted
            </div>
            <button
              type="button"
              data-testid="evolve-propose-btn"
              disabled={core.draftingProposal}
              onClick={() => void core.draftEvolveProposal()}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {core.draftingProposal ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>Draft Proposal (0 quota)</span>
            </button>
          </div>

          {/* Per-agent stats table */}
          {core.evolve && core.evolve.by_agent.length > 0 && (
            <div className="overflow-x-auto border-y border-[var(--hairline)]">
              <table className="w-full border-collapse text-left font-mono-tabular text-[11px]">
                <thead>
                  <tr className="border-b border-[var(--hairline)] text-[var(--muted)]">
                    <th className="py-1.5 pr-3 font-medium">Agent</th>
                    <th className="py-1.5 pr-3 font-medium">Runs</th>
                    <th className="py-1.5 pr-3 font-medium">Verified</th>
                    <th className="py-1.5 pr-3 font-medium">Rejected</th>
                    <th className="py-1.5 pr-3 font-medium">Avg time</th>
                    <th className="py-1.5 font-medium">Avg tok</th>
                  </tr>
                </thead>
                <tbody>
                  {core.evolve.by_agent.map((st) => (
                    <tr
                      key={st.agent}
                      className="border-b border-[var(--hairline)] last:border-b-0"
                    >
                      <td className="py-1.5 pr-3 font-medium text-[var(--ink)]">{st.agent}</td>
                      <td className="py-1.5 pr-3">{st.runs}</td>
                      <td className="py-1.5 pr-3 text-[var(--ok)]">{st.verified_pct}%</td>
                      <td className="py-1.5 pr-3 text-[var(--danger)]">{st.rejected}</td>
                      <td className="py-1.5 pr-3 text-[var(--muted)]">{st.avg_seconds}s</td>
                      <td className="py-1.5 text-[var(--muted)]">
                        {formatTokensCompact(st.avg_tokens)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Recommendations list */}
          {core.evolve && core.evolve.recommendations.length > 0 ? (
            <ul className="list-disc space-y-1 pl-4 text-[12px] leading-relaxed text-[var(--ink)] marker:text-[var(--accent)]">
              {core.evolve.recommendations.map((rec, idx) => (
                <li key={idx}>{rec}</li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px] text-[var(--muted)]">
              {core.loadingEvolve
                ? 'Đang phân tích runlog và phiên làm việc…'
                : 'Chưa phát hiện mẫu lỗi lặp lại. Tiếp tục thu thập dữ liệu chạy thực tế.'}
            </p>
          )}

          {/* Drafted Proposal from Ollama */}
          {core.lastProposal && (
            <div
              data-testid="evolve-proposal-output"
              className="space-y-2 rounded-xl border border-[var(--hairline)] bg-[var(--sticker)] p-3"
            >
              {core.lastProposal.ok && core.lastProposal.content ? (
                <>
                  <div className="flex items-center justify-between font-mono-tabular text-[11px] text-[var(--muted)]">
                    <span>Proposal: {core.lastProposal.proposal_path}</span>
                    <button
                      type="button"
                      onClick={() =>
                        markSaved(
                          `prop-${core.lastProposal?.proposal_path || 'latest'}`,
                          `Evolve Proposal: ${core.lastProposal?.proposal_path || 'Ollama'}`,
                          core.lastProposal?.content || '',
                          ['Evolve']
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1 text-[var(--accent)] hover:underline"
                    >
                      <BookmarkPlus className="h-3 w-3" />
                      <span>lưu sổ tay</span>
                    </button>
                  </div>
                  <MarkdownPreview content={core.lastProposal.content} />
                </>
              ) : (
                <p className="text-[12px] text-[var(--warn)]">
                  {core.lastProposal.reason || 'Ollama chưa sẵn sàng để soạn đề xuất.'}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
