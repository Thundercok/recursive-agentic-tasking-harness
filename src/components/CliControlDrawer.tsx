import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { ESCAPE_PRIORITY } from '../engine/escapeStack';
import { formatUsdCompact } from '../engine/uiDisplay';
import {
  CLI_EFFORTS,
  CLI_LANES,
  CLI_MODES,
  type CliEffort,
  type CliLane,
  type CliMode,
} from '../engine/workGraphCli';
import { useEscapeLayer } from '../hooks/useEscapeLayer';

export interface CliRuntimeInfo {
  name: string;
  available: boolean;
  healthy: boolean;
  note?: string;
  d7_rem?: number | null;
  h5_rem?: number | null;
  quota_source?: string | null;
  eta_seconds?: number | null;
}

export interface CliChatHealth {
  level: string;
  score: number;
  syndrome: string;
  reason: string;
  prescription: string;
  recommended_cmd?: string;
  burn_per_turn: number;
  est_turns_left: number | null;
  signal_pct: number;
  cache_hit_pct?: number | null;
  turn_count: number;
  tokens_used: number;
  token_cap: number;
}

export interface CliDietSavings {
  total_saved_tokens?: number;
  baseline_input_tokens?: number;
  lean_saved_tokens?: number;
  cache_read_tokens?: number;
  dedup_saved_tokens?: number;
  slice_saved_tokens?: number;
  radar_saved_tokens?: number;
  log_compress_saved_tokens?: number;
  local_intercept_saved_tokens?: number;
  handoff_saved_tokens?: number;
  diet_paused?: boolean;
}

export interface CliStatusSnapshot {
  available?: boolean;
  lean_mode?: boolean;
  assist_mode?: boolean;
  local_model?: string;
  route?: { agent?: string; reason?: string; triaged_local?: boolean } | null;
  route_error?: string | null;
  chat_health?: CliChatHealth | null;
  diet_savings?: CliDietSavings | null;
  runtimes?: CliRuntimeInfo[];
}

export interface CliExtraState {
  available?: boolean;
  source?: string;
  leanMode?: boolean;
  dietPaused?: boolean;
  assistMode?: boolean;
  budgetUsd?: number | null;
  /** Dollars the run log counts against the cap since it was set; null with no cap. */
  budgetSpentUsd?: number | null;
  checkCommand?: string;
  ladder?: string[];
  skills?: Array<{ name: string; description: string }>;
  jobs?: Array<{ id: string; status: string; title: string; agent: string }>;
  envKeys?: Array<{ key: string; configured: boolean }>;
  costSummary?: { totalCalls: number; totalTokens: number; estimatedUsd: number };
}

export interface CliModelItem {
  slug: string;
  label?: string;
  lane?: string;
  tier?: string;
}

export interface CliLogItem {
  id: string;
  command: string;
  summary: string;
  output: string;
  ok: boolean;
  at: string;
}

export type CliDrawerTab = 'session' | 'routing' | 'diagnostics' | 'console';

export interface CliLoopCounts {
  turns: number;
  toRules: number;
  toCheck: number;
  proven: number;
  waiting: number;
}

interface CliControlDrawerProps {
  open: boolean;
  initialTab?: CliDrawerTab;
  activeMode: CliMode;
  activeEffort: CliEffort;
  activeLane: CliLane;
  activeModel: string;
  focusedNodeTitle?: string | null;
  /** The chat the user has open (project as the Desk names it + chat id): status, skills and doctor read it. */
  openProject?: string;
  openChatId?: string;
  loopCounts?: CliLoopCounts;
  harnessSummary?: string;
  logs: readonly CliLogItem[];
  onClose: () => void;
  onChangeMode: (mode: CliMode) => void;
  onChangeEffort: (effort: CliEffort) => void;
  onChangeLane: (lane: CliLane) => void;
  onChangeModel: (model: string) => void;
  onRunSlashCommand: (rawCmd: string) => Promise<void> | void;
  onLaunchRace: (laneA: CliLane, laneB: CliLane, prompt: string) => void;
  onUntangle?: () => void;
}

function fmtNum(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '0';
  return n.toLocaleString();
}

export function CliControlDrawer({
  open,
  initialTab = 'session',
  activeMode,
  activeEffort,
  activeLane,
  activeModel,
  focusedNodeTitle,
  openProject = '',
  openChatId = '',
  loopCounts,
  harnessSummary,
  logs,
  onClose,
  onChangeMode,
  onChangeEffort,
  onChangeLane,
  onChangeModel,
  onRunSlashCommand,
  onLaunchRace,
  onUntangle,
}: CliControlDrawerProps) {
  const [tab, setTab] = useState<CliDrawerTab>(initialTab);
  const [status, setStatus] = useState<CliStatusSnapshot | null>(null);
  const [extra, setExtra] = useState<CliExtraState | null>(null);
  const [models, setModels] = useState<CliModelItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Race launcher state
  const [raceLaneA, setRaceLaneA] = useState<CliLane>('claude');
  const [raceLaneB, setRaceLaneB] = useState<CliLane>('agy-gemini');
  const [racePrompt, setRacePrompt] = useState('');
  const [raceNotice, setRaceNotice] = useState<string | null>(null);

  // Budget input
  const [budgetDraft, setBudgetDraft] = useState('');

  // Console input
  const [consoleInput, setConsoleInput] = useState('');
  const [quickCommandsOpen, setQuickCommandsOpen] = useState(false);

  useEscapeLayer(open, ESCAPE_PRIORITY.cliDrawer, onClose);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // Not the server's own folder: the routes read the chat named here, as /rename does.
  const openQuery = new URLSearchParams({ project: openProject, chatId: openChatId }).toString();

  const refreshState = useCallback(async () => {
    setLoading(true);
    try {
      const [statusRes, extraRes, modelsRes] = await Promise.all([
        apiFetch(`/api/rat-core/status?${openQuery}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        apiFetch(`/api/rat/cli-state?${openQuery}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        apiFetch(`/api/rat-core/models?agent=${activeLane === 'auto' ? 'agy-claude' : activeLane}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (statusRes) setStatus(statusRes as CliStatusSnapshot);
      if (extraRes) {
        const parsedExtra = extraRes as CliExtraState;
        setExtra(parsedExtra);
        setBudgetDraft(parsedExtra.budgetUsd != null ? String(parsedExtra.budgetUsd) : '');
      }
      if (modelsRes && Array.isArray((modelsRes as { models?: unknown[] }).models)) {
        setModels((modelsRes as { models: CliModelItem[] }).models);
      }
    } finally {
      setLoading(false);
    }
  }, [activeLane, openQuery]);

  useEffect(() => {
    if (!open) return;
    void refreshState();
  }, [open, refreshState]);

  if (!open) return null;

  const leanOn = extra?.leanMode ?? status?.lean_mode ?? true;
  const dietOn = !(extra?.dietPaused ?? status?.diet_savings?.diet_paused ?? false);
  const assistOn = extra?.assistMode ?? status?.assist_mode ?? true;
  const health = status?.chat_health ?? null;
  const diet = status?.diet_savings ?? null;

  const invokeCommand = async (cmd: string) => {
    setBusyAction(cmd);
    try {
      await onRunSlashCommand(cmd);
      await refreshState();
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="RAT CLI Command and Control Center"
      data-testid="cli-control-drawer"
      className="fixed inset-y-0 right-0 z-60 flex h-full w-full max-w-[540px] flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-[-12px_0_32px_rgba(20,20,19,0.12)]"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3">
        <div className="min-w-0">
          <h2 className="font-editorial text-[18px] font-normal tracking-[-0.01em] text-[var(--ink)]">
            Controls
          </h2>
        </div>
        <div className="flex items-center gap-1.5">
          {onUntangle && (
            <button
              type="button"
              data-testid="cli-untangle-btn"
              onClick={() => {
                onClose();
                onUntangle();
              }}
              className="rounded-[6px] bg-[var(--btn-primary)] px-2.5 py-1 text-[12.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
            >
              Untangle graph
            </button>
          )}
          <button
            type="button"
            data-compact="true"
            onClick={() => void refreshState()}
            disabled={loading}
            aria-label="Refresh status"
            title="Refresh status"
            className="rounded-[6px] border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer disabled:text-[var(--muted)]"
          >
            {loading ? '…' : '↻'}
          </button>
          <button
            type="button"
            data-compact="true"
            data-testid="cli-drawer-close"
            aria-label="Close Controls"
            onClick={onClose}
            className="rounded-[6px] px-2 py-1 text-[12.5px] font-medium text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>

      {/* Tab Bar */}
      <div className="flex items-center gap-1 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-2">
        {(
          [
            { id: 'session', label: 'Now' },
            { id: 'routing', label: 'Agents & Race' },
            { id: 'diagnostics', label: 'Health' },
            { id: 'console', label: 'Log' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={`cli-tab-${item.id}`}
            onClick={() => setTab(item.id)}
            className={`rounded-[6px] px-2.5 py-1 text-[12.5px] whitespace-nowrap transition-colors cursor-pointer ${
              tab === item.id
                ? 'bg-[var(--bg)] font-medium text-[var(--ink)] shadow-[0_1px_2px_rgba(20,20,19,0.06)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {!loading && !status && !extra && (
          <div className="rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-[12px] text-[var(--muted)]">
            Showing local session view. Live CLI status is unavailable right now.
          </div>
        )}
        {tab === 'session' && (
          <>
            {/* Merged Harness Loops Summary */}
            {loopCounts && (
              <section
                data-testid="cli-loops-summary"
                className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5"
              >
                <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                  Loops
                </div>
                <div className="mt-2 grid grid-cols-5 gap-1 border-y border-[var(--border)] py-2 text-center font-mono text-[11px] tabular-nums">
                  <div>
                    <div className="text-[var(--muted)]">Do</div>
                    <div className="font-medium text-[var(--ink)]">{loopCounts.turns}</div>
                  </div>
                  <div>
                    <div className="text-[var(--muted)]">Rules</div>
                    <div className="font-medium text-[var(--ink)]">{loopCounts.toRules}</div>
                  </div>
                  <div>
                    <div className="text-[var(--muted)]">Check</div>
                    <div className="font-medium text-[var(--ink)]">{loopCounts.toCheck}</div>
                  </div>
                  <div>
                    <div className="text-[var(--muted)]">Prove</div>
                    <div className="font-medium text-[var(--ink)]">{loopCounts.proven}</div>
                  </div>
                  <div>
                    <div className="text-[var(--muted)]">You</div>
                    <div className="font-medium text-[var(--accent)]">{loopCounts.waiting}</div>
                  </div>
                </div>
                {harnessSummary && (
                  <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                    {harnessSummary}
                  </p>
                )}
              </section>
            )}

            {/* Quick Toggles */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
              <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                Quick toggles
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-2">
                {[
                  {
                    label: 'Lean',
                    cmd: `/lean ${leanOn ? 'off' : 'on'}`,
                    on: leanOn,
                    hint: 'Compact prompts',
                    testId: 'cli-toggle-lean',
                  },
                  {
                    label: 'Token Diet',
                    cmd: `/diet ${dietOn ? 'off' : 'on'}`,
                    on: dietOn,
                    hint: 'Auto-compress',
                    testId: 'cli-toggle-diet',
                  },
                  {
                    label: 'RAT Assist',
                    cmd: `/assist ${assistOn ? 'off' : 'on'}`,
                    on: assistOn,
                    hint: 'Next-step nudges',
                    testId: 'cli-toggle-assist',
                  },
                ].map((toggle) => (
                  <button
                    key={toggle.label}
                    type="button"
                    data-testid={toggle.testId}
                    disabled={busyAction !== null}
                    onClick={() => void invokeCommand(toggle.cmd)}
                    className={`rounded-[8px] border p-2.5 text-left transition-colors cursor-pointer ${
                      toggle.on
                        ? 'border-[var(--ink-secondary)] bg-[var(--bg-subtle)]'
                        : 'border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--bg-subtle)]/50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[12.5px] font-medium text-[var(--ink)]">{toggle.label}</span>
                      <span
                        className={`font-mono text-[11px] ${
                          toggle.on ? 'text-[var(--ok)]' : 'text-[var(--muted)]'
                        }`}
                      >
                        {toggle.on ? 'ON' : 'OFF'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--muted)]">{toggle.hint}</div>
                  </button>
                ))}
              </div>
            </section>

            {/* Chat Health & Context Actions */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                  Chat health
                </span>
                <button
                  type="button"
                  onClick={() => void invokeCommand('/doctor')}
                  className="font-mono text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink)] underline underline-offset-2 cursor-pointer"
                >
                  Run check
                </button>
              </div>
              {health ? (
                <div className="space-y-1.5 text-[12.5px]">
                  <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                    <span className="font-medium text-[var(--ink)]">
                      {health.score}/100 ({health.level})
                    </span>
                    <span aria-hidden="true" className="text-[var(--muted)]">·</span>
                    <span className="text-[var(--ink-secondary)]">{health.syndrome}</span>
                    <span aria-hidden="true" className="text-[var(--muted)]">·</span>
                    <span className="text-[var(--muted)]">
                      {fmtNum(health.burn_per_turn)} tok/turn
                    </span>
                    {health.est_turns_left != null && (
                      <>
                        <span aria-hidden="true" className="text-[var(--muted)]">·</span>
                        <span className="text-[var(--muted)]">~{health.est_turns_left} turns left</span>
                      </>
                    )}
                  </div>
                  <p className="text-[12.5px] text-[var(--ink-secondary)]">{health.prescription || health.reason}</p>
                </div>
              ) : (
                <p className="text-[12.5px] text-[var(--muted)]">
                  Active chat looks clean or no local session history loaded yet.
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  data-testid="cli-action-handoff"
                  onClick={() => void invokeCommand('/handoff')}
                  className="rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink)] hover:border-[var(--ink-secondary)] cursor-pointer"
                >
                  /handoff compress
                </button>
                <button
                  type="button"
                  data-testid="cli-action-trim"
                  onClick={() => void invokeCommand('/trim')}
                  className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                >
                  /trim bloat
                </button>
                <button
                  type="button"
                  data-testid="cli-action-undo-check"
                  onClick={() => void invokeCommand('/undo')}
                  className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                >
                  /undo dry-run
                </button>
                <button
                  type="button"
                  data-testid="cli-action-check"
                  onClick={() => void invokeCommand('/check')}
                  className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                >
                  /check command
                </button>
              </div>
              {focusedNodeTitle && (
                <div className="pt-1 font-mono text-[11px] text-[var(--muted)]">
                  Focused node: <span className="text-[var(--ink-secondary)]">{focusedNodeTitle}</span>
                </div>
              )}
            </section>

            {/* Token Diet Savings Breakdown */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                  Token Diet savings
                </span>
                <span className="font-mono text-[12.5px] font-medium tabular-nums text-[var(--ok)]">
                  {fmtNum(diet?.total_saved_tokens)} tokens saved
                </span>
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 font-mono text-[12.5px] tabular-nums">
                {[
                  ['Cache reads', diet?.cache_read_tokens],
                  ['Lean mode', diet?.lean_saved_tokens],
                  ['File dedup', diet?.dedup_saved_tokens],
                  ['Code slice', diet?.slice_saved_tokens],
                  ['Radar prefilter', diet?.radar_saved_tokens],
                  ['Log compress', diet?.log_compress_saved_tokens],
                  ['Local intercept', diet?.local_intercept_saved_tokens],
                  ['Handoff', diet?.handoff_saved_tokens],
                ].map(([label, val]) => (
                  <div key={String(label)} className="flex items-center justify-between border-b border-[var(--border)]/50 pb-1">
                    <span className="text-[var(--muted)]">{label}</span>
                    <span className="text-[var(--ink)]">{fmtNum(val as number | undefined)}</span>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}

        {tab === 'routing' && (
          <>
            {/* Mode, Effort, Lane, Model Controls */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-3">
              <div>
                <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                  Mode
                </div>
                <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                  {CLI_MODES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      data-testid={`cli-mode-${m}`}
                      aria-pressed={activeMode === m}
                      onClick={() => onChangeMode(m)}
                      className={`rounded-[6px] border py-1.5 font-mono text-[12.5px] capitalize cursor-pointer transition-colors ${
                        activeMode === m
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                          : 'border-[var(--border)] bg-[var(--bg-subtle)]/50 text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                  Effort
                </div>
                <div className="mt-1.5 grid grid-cols-5 gap-1.5">
                  {CLI_EFFORTS.map((ef) => (
                    <button
                      key={ef}
                      type="button"
                      data-testid={`cli-effort-${ef}`}
                      aria-pressed={activeEffort === ef}
                      onClick={() => onChangeEffort(ef)}
                      className={`rounded-[6px] border py-1 font-mono text-[11px] cursor-pointer transition-colors ${
                        activeEffort === ef
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {ef}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                  Agent lane
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {CLI_LANES.map((lane) => (
                    <button
                      key={lane}
                      type="button"
                      data-testid={`cli-lane-${lane}`}
                      aria-pressed={activeLane === lane}
                      onClick={() => onChangeLane(lane)}
                      className={`rounded-[6px] border px-2.5 py-1 font-mono text-[11px] cursor-pointer transition-colors ${
                        activeLane === lane
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)]'
                      }`}
                    >
                      {lane}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label
                  htmlFor="cli-model-select"
                  className="block font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]"
                >
                  Model pin
                </label>
                <div className="mt-1.5 flex items-center gap-2">
                  <select
                    id="cli-model-select"
                    aria-label="Pin execution model"
                    value={activeModel}
                    onChange={(e) => onChangeModel(e.target.value)}
                    className="flex-1 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--ink)] outline-none"
                  >
                    <option value="">the agent’s default</option>
                    {models.filter((m) => m.slug !== 'default').map((m) => (
                      <option key={m.slug} value={m.slug}>
                        {m.slug}{m.lane ? ` (${m.lane})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </section>

            {/* 2-Lane Race Launcher */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-2.5">
              <div>
                <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                  Compare 2 agents
                </div>
                <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
                  Starts two parallel branches so you can compare diffs and merge the winner.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label="First agent"
                  value={raceLaneA}
                  onChange={(e) => {
                    setRaceLaneA(e.target.value as CliLane);
                    setRaceNotice(null);
                  }}
                  className="rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--ink)]"
                >
                  {CLI_LANES.filter((l) => l !== 'auto').map((l) => (
                    <option key={l} value={l}>
                      Lane A: {l}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Second agent"
                  value={raceLaneB}
                  onChange={(e) => {
                    setRaceLaneB(e.target.value as CliLane);
                    setRaceNotice(null);
                  }}
                  className="rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--ink)]"
                >
                  {CLI_LANES.filter((l) => l !== 'auto').map((l) => (
                    <option key={l} value={l}>
                      Lane B: {l}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  aria-label="Race task prompt"
                  data-testid="cli-race-prompt-input"
                  value={racePrompt}
                  onChange={(e) => {
                    setRacePrompt(e.target.value);
                    setRaceNotice(null);
                  }}
                  placeholder="Describe the task to give to both agents…"
                  className="flex-1 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-2.5 py-1.5 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink-secondary)]"
                />
                <button
                  type="button"
                  data-testid="cli-race-launch-btn"
                  disabled={!racePrompt.trim() || raceLaneA === raceLaneB}
                  onClick={() => {
                    if (!racePrompt.trim() || raceLaneA === raceLaneB) return;
                    onLaunchRace(raceLaneA, raceLaneB, racePrompt.trim());
                    setRacePrompt('');
                    setRaceNotice(`Started race: ${raceLaneA} vs ${raceLaneB}`);
                  }}
                  className="rounded-[7px] bg-[var(--btn-primary)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--btn-primary-ink)] enabled:hover:opacity-92 disabled:bg-[var(--bg-subtle)] disabled:text-[var(--muted)] cursor-pointer"
                >
                  Race →
                </button>
              </div>
              {raceLaneA === raceLaneB && (
                <p className="text-[11.5px] text-[var(--warning)]">
                  Pick two different agents to compare side by side.
                </p>
              )}
              {raceNotice && (
                <p className="text-[11.5px] text-[var(--ok)]">{raceNotice}</p>
              )}
            </section>

            {/* Fallback Ladder & Budget Cap */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-2.5">
              <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                Fallback order &amp; budget
              </div>
              <div className="font-mono text-[12.5px] text-[var(--ink-secondary)]">
                {(extra?.ladder ?? ['claude', 'agy-claude', 'agy-gemini', 'gemini', 'ollama']).join(' → ')}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={10000}
                  step="0.5"
                  aria-label="Session spend budget cap in USD"
                  value={budgetDraft}
                  onChange={(e) => setBudgetDraft(e.target.value)}
                  placeholder="Unlimited (USD)"
                  className="w-44 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-2.5 py-1 font-mono text-[12.5px] text-[var(--ink)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => void invokeCommand(`/budget ${budgetDraft.trim() || '0'}`)}
                  className="rounded-[7px] border border-[var(--border)] px-2.5 py-1 text-[12.5px] text-[var(--ink)] hover:border-[var(--ink-secondary)] cursor-pointer"
                >
                  Save cap
                </button>
              </div>
              {extra?.budgetUsd != null && (
                <p data-testid="cli-budget-spent" className="text-[11.5px] text-[var(--muted)]">
                  ${(extra.budgetSpentUsd ?? 0).toFixed(2)} of ${extra.budgetUsd.toFixed(2)} spent since the cap was set; new
                  turns are refused once it is reached.
                </p>
              )}
            </section>
          </>
        )}

        {tab === 'diagnostics' && (
          <>
            {/* Runtimes & Quotas */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
              <div className="flex items-center justify-between gap-2 pb-2">
                <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                  Runtimes &amp; quotas
                </span>
                <div className="flex items-center gap-2">
                  {status?.route?.agent && (
                    <span className="font-mono text-[11px] text-[var(--ink)]">
                      Route: {status.route.agent}
                    </span>
                  )}
                  <button
                    type="button"
                    data-compact="true"
                    disabled={loading}
                    onClick={() => void refreshState()}
                    className="rounded-[5px] border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--muted)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer disabled:opacity-50"
                  >
                    {loading ? 'Refreshing…' : 'Refresh'}
                  </button>
                </div>
              </div>
              <div className="divide-y divide-[var(--border)]/60 font-mono text-[12.5px]">
                {(status?.runtimes ?? []).length > 0 ? (
                  (status?.runtimes ?? []).map((rt) => (
                    <div key={rt.name} className="flex items-center justify-between gap-2 py-1.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`inline-block h-1.5 w-1.5 rounded-full ${
                            rt.available && rt.healthy ? 'bg-[var(--ok)]' : 'bg-[var(--muted)]/50'
                          }`}
                        />
                        <span className="font-medium text-[var(--ink)]">{rt.name}</span>
                        {rt.note && (
                          <span className="truncate text-[11px] text-[var(--muted)]">{rt.note}</span>
                        )}
                      </div>
                      <span className="shrink-0 tabular-nums text-[var(--ink-secondary)]">
                        5h:{rt.h5_rem != null ? `${rt.h5_rem}%` : '—'} · 7d:{rt.d7_rem != null ? `${rt.d7_rem}%` : '—'}
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="py-1.5 text-[12.5px] font-sans text-[var(--muted)]">
                    No runtime quota probes returned yet. Click Refresh or run /quota.
                  </p>
                )}
              </div>
            </section>

            {/* Cost Summary & Jobs */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-2">
              <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                Cost &amp; background jobs
              </div>
              <div className="font-mono text-[12.5px] tabular-nums text-[var(--ink)]">
                {fmtNum(extra?.costSummary?.totalCalls)} calls · {fmtNum(extra?.costSummary?.totalTokens)} tokens ·{' '}
                {formatUsdCompact(extra?.costSummary?.estimatedUsd)} est
              </div>
              {(extra?.jobs ?? []).length > 0 ? (
                <div className="divide-y divide-[var(--border)]/60 pt-1 font-mono text-[11px]">
                  {(extra?.jobs ?? []).map((job) => (
                    <div key={job.id} className="flex items-center justify-between gap-2 py-1">
                      <span className="truncate text-[var(--ink)]">{job.title || job.id}</span>
                      <span className="shrink-0 text-[var(--muted)]">{job.status}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[12.5px] text-[var(--muted)]">No background daemon jobs queued.</p>
              )}
            </section>

            {/* Installed Skills & Masked Env Keys */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-2.5">
              <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                Environment keys (masked)
              </div>
              <div className="grid grid-cols-1 gap-1 font-mono text-[11px]">
                {(extra?.envKeys ?? []).map((ek) => (
                  <div key={ek.key} className="flex items-center justify-between border-b border-[var(--border)]/45 pb-1">
                    <span className="text-[var(--ink-secondary)]">{ek.key}</span>
                    <span className={ek.configured ? 'text-[var(--ok)]' : 'text-[var(--muted)]'}>
                      {ek.configured ? 'configured' : 'unset'}
                    </span>
                  </div>
                ))}
              </div>
              {(extra?.skills ?? []).length > 0 && (
                <div className="pt-2">
                  <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--muted)]">
                    Installed skills
                  </div>
                  <div className="mt-1 space-y-1 text-[12.5px]">
                    {(extra?.skills ?? []).map((sk) => (
                      <div key={sk.name} className="text-[var(--ink-secondary)]">
                        <span className="font-mono font-medium text-[var(--ink)]">{sk.name}</span>
                        {sk.description ? ` — ${sk.description}` : ''}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </>
        )}

        {tab === 'console' && (
          <section className="flex h-full flex-col gap-3">
            {/* Collapsible Quick-Run CLI Chips */}
            <div className="space-y-2">
              <button
                type="button"
                data-compact="true"
                aria-expanded={quickCommandsOpen}
                onClick={() => setQuickCommandsOpen((v) => !v)}
                className="text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                {quickCommandsOpen ? 'Hide quick commands' : 'Quick commands…'}
              </button>
              {quickCommandsOpen && (
                <div className="flex flex-wrap gap-1.5">
                  {['/status', '/vitals', '/efficiency', '/history', '/quota', '/router', '/doctor', '/cost', '/ps', '/skills', '/env', '/check'].map(
                    (cmd) => (
                      <button
                        key={cmd}
                        type="button"
                        data-testid={`cli-quick-${cmd.slice(1)}`}
                        onClick={() => void invokeCommand(cmd)}
                        className="rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[11px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        {cmd}
                      </button>
                    )
                  )}
                </div>
              )}
            </div>

            {/* Interactive Slash Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = consoleInput.trim();
                if (!trimmed) return;
                const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
                setConsoleInput('');
                void invokeCommand(normalized);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                aria-label="Run RAT CLI slash command"
                data-testid="cli-console-input"
                value={consoleInput}
                onChange={(e) => setConsoleInput(e.target.value)}
                placeholder="Type any CLI command, e.g. /quota, /effort high, /autogroup…"
                className="flex-1 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-3 py-1.5 font-mono text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink-secondary)]"
              />
              <button
                type="submit"
                data-testid="cli-console-run"
                className="rounded-[7px] bg-[var(--ink)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--bg)] hover:opacity-90 cursor-pointer"
              >
                Run
              </button>
            </form>

            {/* Command Output Log */}
            <div className="flex-1 space-y-2.5 overflow-y-auto">
              {logs.length === 0 ? (
                <div className="rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]/40 p-3.5 text-[12.5px] text-[var(--muted)]">
                  Click any command above or type a <span className="font-mono">/command</span> in the Work Graph dock to see structured output here.
                </div>
              ) : (
                logs.map((entry) => (
                  <div
                    key={entry.id}
                    data-testid="cli-log-entry"
                    className="rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] p-3"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="font-medium text-[var(--ink)]">{entry.command}</span>
                      <span className={entry.ok ? 'text-[var(--ok)]' : 'text-[var(--danger)]'}>
                        {entry.at}
                      </span>
                    </div>
                    <div className="mt-1 text-[12.5px] text-[var(--ink-secondary)]">{entry.summary}</div>
                    {entry.output && entry.output !== entry.summary && (
                      <pre className="mt-2 max-h-[180px] overflow-auto rounded-[6px] border border-[var(--border)]/70 bg-[var(--bg)] p-2 font-mono text-[11px] leading-relaxed text-[var(--ink-secondary)] whitespace-pre-wrap">
                        {entry.output}
                      </pre>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
