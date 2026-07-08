import {
  Activity,
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Loader2,
  Pin,
  RefreshCw,
  Scissors,
  Server,
  XCircle,
} from 'lucide-react';
import type { UseAgentPCoreReturn } from '../hooks/useAgentPCore';
import {
  formatQuotaCompact,
  formatQuotaEtaCompact,
  formatTokensCompact,
  mapVitalsLevelToHealth,
  type AgentPCoreLaneSelection,
} from '../engine/agentPCoreBridge';

export interface ServerHealthInfo {
  ok: boolean;
  version?: string;
  hasGeminiKey: boolean;
  hasPythonBridge: boolean;
  hasAgentPCore: boolean;
  pythonRunner: string | null;
  workspaceStorage?: string;
  model: string;
  debugTerminalEnabled?: boolean;
  stubMode?: boolean;
}

interface DiagnosticsViewProps {
  core: UseAgentPCoreReturn;
  health: ServerHealthInfo | null;
  loadingHealth: boolean;
  onRefreshAll: () => void;
  onSaveToNote: (title: string, content: string, tags?: string[]) => void;
}

export function DiagnosticsView({
  core,
  health,
  loadingHealth,
  onRefreshAll,
  onSaveToNote,
}: DiagnosticsViewProps) {
  const isRefreshing = core.loadingStatus || loadingHealth;

  return (
    <div
      data-testid="diagnostics-view"
      className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6"
    >
      <div className="mx-auto w-full max-w-4xl space-y-6">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-[19px] font-semibold tracking-tight text-[var(--ink)]">
              System &amp; Diagnostics
            </h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
              Real-time runtime availability, local inference bridges, provider quotas, and session context health.
            </p>
          </div>
          <button
            type="button"
            data-testid="diagnostics-refresh-btn"
            disabled={isRefreshing}
            onClick={onRefreshAll}
            className="agent-p-hand-btn shrink-0 px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* 1. Local Infrastructure & Providers */}
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-[var(--ink)]">
            <Server className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="font-display text-[15px] font-semibold">Server &amp; Local Inference</h2>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <StatusTile
              label="Python CLI Bridge"
              ready={Boolean(health?.hasPythonBridge)}
              value={health?.hasPythonBridge ? health.pythonRunner || 'detected' : 'not detected'}
              detail="Local allowlisted /api/agent-p/exec runner"
            />
            <StatusTile
              label="agent_p_core Harness"
              ready={Boolean(health?.hasAgentPCore && core.status?.available)}
              value={
                core.status?.available
                  ? `auto-triage ${core.status.auto_triage ? 'on' : 'off'}`
                  : health?.hasAgentPCore
                    ? 'package present'
                    : 'unavailable'
              }
              detail={core.status?.local_model ? `Local triage: ${core.status.local_model}` : 'Isolated git worktree engine'}
            />
            <StatusTile
              label={health?.stubMode ? 'Stubs Mode (Zero API)' : 'Gemini Model API'}
              ready={Boolean(health?.stubMode || health?.hasGeminiKey)}
              value={
                health?.stubMode
                  ? 'stub/agent-p-local'
                  : health?.hasGeminiKey
                    ? health.model
                    : 'not configured'
              }
              detail={
                health?.stubMode
                  ? 'All chat, race, Q&A, translate & terminal calls run locally with 0 paid API'
                  : health?.hasGeminiKey
                    ? 'Streaming chat, multimodal vision & fallback'
                    : 'Running local deterministic mode only'
              }
            />
          </div>
        </section>

        {/* 2. Agent Runtimes & Quotas */}
        <section className="space-y-3 border-t border-[var(--border)] pt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-[var(--ink)]">
                Agent Runtimes &amp; Quotas
              </h2>
              <p className="text-[12px] text-[var(--muted)]">
                {core.status?.route
                  ? `Default route: ${core.status.route.agent} (${core.status.route.reason})`
                  : core.status?.available
                    ? 'Probed from local PATH — install CLIs or start Ollama to enable lanes.'
                    : core.status?.reason || 'Probing runtimes…'}
              </p>
            </div>
            <span className="font-mono-tabular text-[11.5px] text-[var(--muted)]">
              Pinned: <strong className="text-[var(--ink)]">{core.pinnedLane}</strong>
            </span>
          </div>

          {core.status?.runtimes && core.status.runtimes.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--sticker)]">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--bg-elevated)]/60 text-[11.5px] text-[var(--muted)]">
                    <th className="px-3.5 py-2 font-medium">Runtime</th>
                    <th className="px-3.5 py-2 font-medium">Availability</th>
                    <th className="px-3.5 py-2 font-medium">Quota</th>
                    <th className="px-3.5 py-2 font-medium">Note</th>
                    <th className="px-3.5 py-2 text-right font-medium">Lane</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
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
                    const barColor =
                      pct !== null && pct < 15
                        ? 'bg-[var(--danger)]'
                        : pct !== null && pct < 40
                          ? 'bg-[var(--warn)]'
                          : 'bg-[var(--ok)]';

                    return (
                      <tr key={rt.name} data-testid={`diag-runtime-${rt.name}`}>
                        <td className="px-3.5 py-2.5 font-mono-tabular font-medium text-[var(--ink)]">
                          {rt.name}
                        </td>
                        <td className="px-3.5 py-2.5 font-mono-tabular text-[11.5px]">
                          {!rt.available ? (
                            <span className="inline-flex items-center gap-1 text-[var(--muted)]">
                              <XCircle className="h-3.5 w-3.5" />
                              <span>offline</span>
                            </span>
                          ) : rt.healthy ? (
                            <span className="inline-flex items-center gap-1 text-[var(--ok)]">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>ready</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[var(--warn)]">
                              <AlertTriangle className="h-3.5 w-3.5" />
                              <span>limited</span>
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {pct !== null && rt.available && (
                              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                                <div
                                  className={`h-full rounded-full ${barColor}`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            )}
                            <span className="font-mono-tabular text-[11.5px] text-[var(--ink-secondary)]">
                              {formatQuotaCompact(rt)}
                            </span>
                            {formatQuotaEtaCompact(rt.eta_seconds) && (
                              <span
                                className="font-mono-tabular text-[11px] text-[var(--muted)]"
                                title="Estimated run-out time at recent 90m pace"
                              >
                                · {formatQuotaEtaCompact(rt.eta_seconds)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5 text-[12px] text-[var(--muted)]">
                          {rt.note || '—'}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              core.setPinnedLane(
                                (isPinned ? 'auto' : rt.name) as AgentPCoreLaneSelection
                              )
                            }
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono-tabular text-[11px] transition-colors cursor-pointer ${
                              isPinned
                                ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                                : 'border-[var(--border-ink)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--line)] hover:text-[var(--ink)]'
                            }`}
                          >
                            <Pin className="h-3 w-3" />
                            <span>{isPinned ? 'Pinned' : 'Pin'}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3 text-[12.5px] text-[var(--muted)]">
              No runtime probes returned yet.
            </p>
          )}
        </section>

        {/* 3. Session Vitals & Zero-Quota Handoff */}
        <section className="space-y-3 border-t border-[var(--border)] pt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[var(--accent)]" />
              <div>
                <h2 className="font-display text-[15px] font-semibold text-[var(--ink)]">
                  Session Vitals &amp; Context Health
                </h2>
                <p className="text-[12px] text-[var(--muted)]">
                  Monitors Claude Code and Antigravity context usage, compactions, and drift.
                </p>
              </div>
            </div>

            <button
              type="button"
              data-testid="diag-handoff-btn"
              disabled={core.runningHandoff}
              onClick={() => void core.runHandoff()}
              className="agent-p-hand-btn px-3 py-1 font-mono-tabular text-[11.5px] disabled:opacity-50"
            >
              {core.runningHandoff ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Scissors className="h-3.5 w-3.5 text-[var(--accent)]" />
              )}
              <span>Run /handoff</span>
            </button>
          </div>

          {core.vitals && core.vitals.sessions.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {core.vitals.sessions.map((s, idx) => {
                const healthState = mapVitalsLevelToHealth(s.level);
                const healthTone =
                  healthState === 'rot'
                    ? 'text-[var(--danger)]'
                    : healthState === 'drifting'
                      ? 'text-[var(--warn)]'
                      : 'text-[var(--ok)]';
                return (
                  <div
                    key={`${s.source}-${idx}`}
                    className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-3.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono-tabular text-[12.5px] font-medium text-[var(--ink)]">
                        {s.source}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 font-mono-tabular text-[11.5px] font-medium ${healthTone}`}
                      >
                        {healthState === 'rot' ? (
                          <XCircle className="h-3.5 w-3.5" />
                        ) : healthState === 'drifting' ? (
                          <AlertTriangle className="h-3.5 w-3.5" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        <span>{healthState}</span>
                      </span>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                      <div
                        className={`h-full rounded-full ${
                          healthState === 'rot'
                            ? 'bg-[var(--danger)]'
                            : healthState === 'drifting'
                              ? 'bg-[var(--warn)]'
                              : 'bg-[var(--ok)]'
                        }`}
                        style={{ width: `${Math.max(0, Math.min(100, s.remaining_pct))}%` }}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11.5px] text-[var(--muted)]">
                      <span>{s.remaining_pct}% remaining</span>
                      <span>
                        {formatTokensCompact(s.context_tokens)} / {formatTokensCompact(s.context_limit)}
                      </span>
                      <span>
                        {s.compactions} compact · {s.corrections} corr
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="rounded-xl border border-[var(--border)] bg-[var(--sticker)]/70 px-4 py-3 text-[12.5px] text-[var(--muted)]">
              No active Claude Code (~/.claude/projects) or Antigravity session logs detected on this host.
            </p>
          )}

          {core.lastHandoff && (
            <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-3.5 text-[12px]">
              {core.lastHandoff.ok ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono-tabular text-[11.5px] text-[var(--ok)]">
                      Handoff complete · {formatTokensCompact(core.lastHandoff.tokens_before)} →{' '}
                      {formatTokensCompact(core.lastHandoff.tokens_after)} tok ·{' '}
                      {core.lastHandoff.used_ollama ? 'Ollama (0 quota)' : 'deterministic'}
                    </span>
                    {core.lastHandoff.summary && (
                      <button
                        type="button"
                        onClick={() =>
                          onSaveToNote(
                            `Handoff ${core.lastHandoff?.new_chat_id || 'session'}`,
                            core.lastHandoff?.summary || '',
                            ['Handoff']
                          )
                        }
                        className="inline-flex items-center gap-1 text-[11.5px] text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        <BookmarkPlus className="h-3.5 w-3.5" />
                        <span>Save to Notes</span>
                      </button>
                    )}
                  </div>
                  {core.lastHandoff.summary && (
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-[var(--border)] bg-[var(--bg-code)] p-2.5 font-mono-tabular text-[11.5px] text-[var(--ink-secondary)]">
                      {core.lastHandoff.summary}
                    </pre>
                  )}
                </>
              ) : (
                <p className="text-[var(--warn)]">
                  {core.lastHandoff.reason || 'Handoff could not complete.'}
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function StatusTile({
  label,
  ready,
  value,
  detail,
}: {
  label: string;
  ready: boolean;
  value: string;
  detail: string;
}) {
  return (
    <div className="space-y-1.5 rounded-xl border border-[var(--border)] bg-[var(--sticker)] p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-[var(--ink)]">{label}</span>
        {ready ? (
          <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[var(--ok)]">
            <CheckCircle2 className="h-3 w-3" />
            <span>active</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[var(--muted)]">
            <AlertTriangle className="h-3 w-3" />
            <span>standby</span>
          </span>
        )}
      </div>
      <div className="truncate font-mono-tabular text-[12px] text-[var(--ink-secondary)]">
        {value}
      </div>
      <p className="text-[11.5px] text-[var(--muted)]">{detail}</p>
    </div>
  );
}
