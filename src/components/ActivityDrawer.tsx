import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BookmarkPlus,
  CheckCircle2,
  FileCode2,
  History,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import type { UseAgentPCoreReturn } from '../hooks/useAgentPCore';
import type { ActivityTab } from '../hooks/useTurnExecution';
import { formatTokensCompact } from '../engine/agentPCoreBridge';
import { DiagnosticsView, type ServerHealthInfo } from './DiagnosticsView';
import { MarkdownPreview } from './MarkdownPreview';

interface ActivityDrawerProps {
  activeTab: ActivityTab;
  onSelectTab: (tab: ActivityTab) => void;
  core: UseAgentPCoreReturn;
  health: ServerHealthInfo | null;
  loadingHealth: boolean;
  onRefreshAll: () => void;
  onSaveToNote: (title: string, content: string, tags?: string[]) => void;
  onLoadPromptIntoComposer: (prompt: string) => void;
}

export function ActivityDrawer({
  activeTab,
  onSelectTab,
  core,
  health,
  loadingHealth,
  onRefreshAll,
  onSaveToNote,
  onLoadPromptIntoComposer,
}: ActivityDrawerProps) {
  const [verdictFilter, setVerdictFilter] = useState<'all' | 'verified' | 'low' | 'rejected'>('all');
  const [historyQuery, setHistoryQuery] = useState('');

  useEffect(() => {
    if (activeTab === 'history' && core.history === null) {
      void core.refreshHistory();
    } else if (activeTab === 'evolve' && core.evolve === null) {
      void core.refreshEvolve();
    }
  }, [activeTab, core]);

  const filteredHistory = useMemo(() => {
    const entries = core.history?.entries ?? [];
    const q = historyQuery.trim().toLowerCase();
    return entries.filter((e) => {
      if (verdictFilter !== 'all' && e.verdict !== verdictFilter) return false;
      if (q && !e.task_id.toLowerCase().includes(q) && !e.agent.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [core.history?.entries, historyQuery, verdictFilter]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 3 focused tabs — zero duplicated runner form */}
      <div
        role="tablist"
        aria-label="Activity sections"
        className="flex shrink-0 items-center gap-1 border-b border-[var(--hairline)] px-4 py-2 text-[12px]"
      >
        <TabButton
          active={activeTab === 'health'}
          testId="activity-tab-health"
          icon={<Activity className="h-3.5 w-3.5" />}
          label="Health & Quotas"
          onClick={() => onSelectTab('health')}
        />
        <TabButton
          active={activeTab === 'history'}
          testId="activity-tab-history"
          icon={<History className="h-3.5 w-3.5" />}
          label="Run History"
          count={core.history?.entries.length}
          onClick={() => onSelectTab('history')}
        />
        <TabButton
          active={activeTab === 'evolve'}
          testId="activity-tab-evolve"
          icon={<Sparkles className="h-3.5 w-3.5" />}
          label="Evolve"
          onClick={() => onSelectTab('evolve')}
        />
      </div>

      {/* TAB 1: Health & Quotas */}
      {activeTab === 'health' && (
        <DiagnosticsView
          core={core}
          health={health}
          loadingHealth={loadingHealth}
          onRefreshAll={onRefreshAll}
          onSaveToNote={onSaveToNote}
        />
      )}

      {/* TAB 2: Run History & Raw Diff Ledger */}
      {activeTab === 'history' && (
        <div
          data-testid="activity-view-history"
          className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative min-w-[180px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
              <input
                type="text"
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="Filter by task id or agent…"
                className="w-full rounded-lg border border-[var(--hairline)] bg-[var(--bg-surface)] py-1.5 pl-8 pr-3 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={core.loadingHistory}
              onClick={() => void core.refreshHistory()}
              className="agent-p-sticker-btn h-8 px-2.5 text-[11.5px] font-medium disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${core.loadingHistory ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 font-mono-tabular text-[11px]">
            {(['all', 'verified', 'low', 'rejected'] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setVerdictFilter(status)}
                className={`rounded-md border px-2.5 py-1 transition-colors cursor-pointer ${
                  verdictFilter === status
                    ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                    : 'border-[var(--hairline)] bg-[var(--bg-surface)] text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {status}
              </button>
            ))}
          </div>

          {filteredHistory.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]">
              <table className="w-full border-collapse text-left font-mono-tabular text-[11.5px]">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--bg-elevated)]/65 text-[10.5px] text-[var(--muted)]">
                    <th className="px-3 py-2 font-medium">Task ID</th>
                    <th className="px-3 py-2 font-medium">Agent</th>
                    <th className="px-3 py-2 font-medium">Verifier</th>
                    <th className="px-3 py-2 text-right font-medium">Time</th>
                    <th className="px-3 py-2 text-right font-medium">Tokens</th>
                    <th className="px-3 py-2 text-right font-medium">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--hairline)]">
                  {filteredHistory.map((entry) => {
                    const selected = core.selectedRawTaskId === entry.task_id;
                    return (
                      <tr
                        key={`${entry.task_id}-${entry.timestamp}`}
                        className={selected ? 'bg-[var(--accent-subtle)]/55' : ''}
                      >
                        <td className="max-w-[170px] truncate px-3 py-2 text-[var(--ink)]">
                          {entry.task_id}
                        </td>
                        <td className="px-3 py-2 text-[var(--ink-secondary)]">{entry.agent}</td>
                        <td className="px-3 py-2">
                          <VerdictInline verdict={entry.verdict} />
                        </td>
                        <td className="px-3 py-2 text-right text-[var(--muted)]">
                          {entry.seconds}s
                        </td>
                        <td className="px-3 py-2 text-right text-[var(--muted)]">
                          {formatTokensCompact(entry.tokens)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => void core.inspectRawLog(entry.task_id)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-ink)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--line)] hover:text-[var(--ink)] cursor-pointer"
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
            <div className="rounded-xl border border-dashed border-[var(--border-ink)] bg-[var(--bg-surface)]/70 px-4 py-5 text-[12.5px] text-[var(--muted)]">
              No logged runs in <code className="font-mono-tabular text-[11.5px]">runlog.jsonl</code> match this filter yet.
              Run any task with a pinned lane or <code className="font-mono-tabular text-[11.5px]">/race</code> in the main composer to record verified runs here.
            </div>
          )}

          {/* Confined Raw Diff & Stdout Preview */}
          {core.selectedRawTaskId && (
            <div
              data-testid="raw-log-preview"
              className="agent-p-paper-sheet space-y-3 rounded-xl p-4"
            >
              <div className="flex items-center justify-between gap-2 font-mono-tabular text-[12px]">
                <span className="truncate font-medium text-[var(--ink)]">
                  Raw log · {core.selectedRawTaskId}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  {core.rawPreview?.ok && core.rawPreview.task && (
                    <button
                      type="button"
                      onClick={() => onLoadPromptIntoComposer(core.rawPreview?.task ?? '')}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-ink)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      <ArrowUpRight className="h-3 w-3" />
                      <span>Load prompt</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={core.clearRawLog}
                    aria-label="Close raw log preview"
                    className="rounded-md p-1 text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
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
                  {core.rawPreview.task && (
                    <div className="rounded-lg border border-[var(--hairline)] bg-[var(--bg-elevated)]/60 px-3 py-2 text-[12px] text-[var(--ink-secondary)]">
                      {core.rawPreview.task}
                    </div>
                  )}
                  {core.rawPreview.diff && (
                    <MarkdownPreview content={`\`\`\`diff\n${core.rawPreview.diff}\n\`\`\``} />
                  )}
                  {core.rawPreview.stdout && (
                    <pre className="max-h-56 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--bg-code)] p-3 font-mono-tabular text-[11.5px] text-[var(--ink-secondary)]">
                      {core.rawPreview.stdout}
                    </pre>
                  )}
                  {core.rawPreview.stderr && (
                    <pre className="max-h-40 overflow-auto rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-bg)] p-3 font-mono-tabular text-[11.5px] text-[var(--danger)]">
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

      {/* TAB 3: Evolve Diagnostics */}
      {activeTab === 'evolve' && (
        <div
          data-testid="activity-view-evolve"
          className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4"
        >
          <div className="agent-p-paper-sheet flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
            <div className="space-y-0.5">
              <h2 className="font-hand text-[22px] leading-tight text-[var(--ink)]">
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
              className="agent-p-sticker-btn h-8 px-3 text-[12px] font-medium disabled:opacity-50"
            >
              {core.draftingProposal ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              )}
              <span>Draft Proposal (Ollama · 0 quota)</span>
            </button>
          </div>

          {core.evolve && core.evolve.by_agent.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]">
              <table className="w-full border-collapse text-left font-mono-tabular text-[11.5px]">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--bg-elevated)]/65 text-[10.5px] text-[var(--muted)]">
                    <th className="px-3 py-2 font-medium">Agent</th>
                    <th className="px-3 py-2 text-right font-medium">Runs</th>
                    <th className="px-3 py-2 text-right font-medium">Verified</th>
                    <th className="px-3 py-2 text-right font-medium">Rejected</th>
                    <th className="px-3 py-2 text-right font-medium">Avg time</th>
                    <th className="px-3 py-2 text-right font-medium">Avg tokens</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--hairline)]">
                  {core.evolve.by_agent.map((st) => (
                    <tr key={st.agent}>
                      <td className="px-3 py-2 font-medium text-[var(--ink)]">{st.agent}</td>
                      <td className="px-3 py-2 text-right">{st.runs}</td>
                      <td className="px-3 py-2 text-right text-[var(--ok)]">{st.verified_pct}%</td>
                      <td className="px-3 py-2 text-right text-[var(--danger)]">{st.rejected}</td>
                      <td className="px-3 py-2 text-right text-[var(--muted)]">
                        {st.avg_seconds}s
                      </td>
                      <td className="px-3 py-2 text-right text-[var(--muted)]">
                        {formatTokensCompact(st.avg_tokens)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--border-ink)] bg-[var(--bg-surface)]/70 px-4 py-4 text-[12.5px] text-[var(--muted)]">
              Not enough runlog data yet to compare agent accuracy and token efficiency.
            </div>
          )}

          {core.evolve && core.evolve.recommendations.length > 0 && (
            <div className="agent-p-paper-sheet space-y-2 rounded-xl p-4">
              <h3 className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-[var(--muted)]">
                Recommendations
              </h3>
              <ul className="list-disc space-y-1.5 pl-4 text-[12.5px] leading-relaxed text-[var(--ink)]">
                {core.evolve.recommendations.map((rec, idx) => (
                  <li key={idx}>{rec}</li>
                ))}
              </ul>
            </div>
          )}

          {core.lastProposal && (
            <div className="agent-p-paper-sheet space-y-2 rounded-xl p-4 text-[12.5px]">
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
                          ['Evolve', 'agent_p_core']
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
  );
}

function TabButton({
  active,
  testId,
  icon,
  label,
  count,
  onClick,
}: {
  active: boolean;
  testId: string;
  icon: React.ReactNode;
  label: string;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-testid={testId}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium transition-colors cursor-pointer ${
        active
          ? 'bg-[var(--accent-subtle)] text-[var(--ink)]'
          : 'text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)]'
      }`}
    >
      {icon}
      <span>{label}</span>
      {typeof count === 'number' && count > 0 && (
        <span className="font-mono-tabular text-[10.5px] text-[var(--muted)]">{count}</span>
      )}
    </button>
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
