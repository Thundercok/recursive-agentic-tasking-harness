import type { CaseReport, VerifierVerdictStatus } from './caseContract';
import { normalizeCaseReport } from './caseContract';

export const RAT_CORE_LANES = [
  'agy-claude',
  'agy-gemini',
  'agy-orch',
  'agy-cheap',
  'claude',
  'gemini',
  'ollama',
] as const;

export type RatCoreAgentName = (typeof RAT_CORE_LANES)[number];
export type RatCoreLaneSelection = 'auto' | RatCoreAgentName;
export type ChatHealthState = 'ok' | 'drifting' | 'rot';
export type AgentSubView = 'run' | 'runtimes' | 'history' | 'evolve';

export interface RuntimeStatusItem {
  name: string;
  available: boolean;
  healthy: boolean;
  note: string;
  d7_rem: number | null;
  h5_rem: number | null;
  quota_source: 'exact' | 'estimated' | 'unlimited' | 'api' | 'none';
  quota_age_seconds: number | null;
}

export interface PrepaidQuotaEvent {
  timestamp: string;
  source: 'chat' | 'agent' | 'qa' | 'translate' | 'harness';
  tokens: number;
  model: string;
}

export interface PrepaidQuotaSnapshot {
  ok: boolean;
  usedTokens: number;
  balanceTokens: number;
  remainingTokens: number;
  usagePct: number;
  level: 'healthy' | 'warning' | 'critical';
  creditsRemaining: number | null;
  model: string;
  hasGeminiKey: boolean;
  breakdown: {
    chat: number;
    agent: number;
    qa: number;
    translate: number;
    harness: number;
  };
  recentEvents: PrepaidQuotaEvent[];
  cycleStartedAt: string;
  updatedAt: string;
  error?: string;
}

export type RatCoreHealthSyndrome =
  | 'healthy'
  | 'bloat'
  | 'sludge'
  | 'thrashing'
  | 'spinning'
  | 'topic_shift';

export interface RatCoreChatHealth {
  level: ChatHealthState;
  score: number;
  syndrome: RatCoreHealthSyndrome;
  reason: string;
  prescription: string;
  recommended_cmd: string;
  burn_per_turn: number;
  est_turns_left: number | null;
  signal_pct: number;
  cache_hit_pct: number | null;
  turn_count: number;
  tokens_used: number;
  token_cap: number;
}

export interface RatCoreDietSavings {
  lean_saved_tokens: number;
  cache_read_tokens: number;
  slice_saved_tokens: number;
  radar_saved_tokens: number;
  local_intercept_saved_tokens: number;
  handoff_saved_tokens: number;
  total_saved_tokens: number;
}

export interface RatCoreModelOption {
  slug: string;
  label: string;
}

export interface RatCoreTrimResponse {
  ok: boolean;
  available: boolean;
  chat_id?: string;
  tokens_before: number;
  tokens_after: number;
  saved: number;
  reason?: string;
}

export interface RatCoreStatus {
  available: boolean;
  reason?: string;
  auto_triage: boolean;
  local_model: string;
  credits: number | null;
  lean_mode?: boolean;
  assist_mode?: boolean;
  chat_health?: RatCoreChatHealth | null;
  diet_savings?: RatCoreDietSavings | null;
  route: {
    agent: string;
    reason: string;
    triaged_local: boolean;
  } | null;
  runtimes: RuntimeStatusItem[];
}

export interface SessionVitalsItem {
  source: 'claude' | 'antigravity';
  context_tokens: number;
  context_limit: number;
  context_pct: number;
  remaining_pct: number;
  compactions: number;
  corrections: number;
  level: 'green' | 'yellow' | 'red';
}

export interface RatCoreVitals {
  available: boolean;
  reason?: string;
  sessions: SessionVitalsItem[];
  claude_limits: { h5_rem: number | null; d7_rem: number | null } | null;
  overall: ChatHealthState;
}

export interface RunLogEntryItem {
  task_id: string;
  agent: string;
  version: string;
  tokens: number | null;
  seconds: number;
  verdict: VerifierVerdictStatus;
  raw_log_paths: string[];
  timestamp: string;
}

export interface RatCoreHistoryResponse {
  available: boolean;
  reason?: string;
  entries: RunLogEntryItem[];
}

export interface RawLogPreview {
  ok: boolean;
  task_id?: string;
  agent?: string;
  version?: string;
  verdict?: VerifierVerdictStatus;
  exit_code?: number;
  task?: string;
  stdout?: string;
  stderr?: string;
  diff?: string;
  unsupported_claims?: string[];
  error?: string;
}

export interface EvolveAgentStat {
  agent: string;
  runs: number;
  verified_pct: number;
  rejected: number;
  avg_seconds: number;
  avg_tokens: number;
}

export interface RatCoreEvolveReport {
  available: boolean;
  reason?: string;
  total_runs: number;
  by_agent: EvolveAgentStat[];
  corrected_count: number;
  wasted_cloud_count: number;
  recommendations: string[];
}

export interface RatCoreRaceCandidate {
  task_id: string;
  agent: string;
  version: string;
  verdict: VerifierVerdictStatus;
  exit_code: number;
  seconds: number;
  tokens: number | null;
  response: string;
  diff: string;
  unsupported_claims: string[];
  is_winner: boolean;
}

export interface RatCoreRunResponse {
  ok: boolean;
  available: boolean;
  mode: 'single' | 'race' | 'unavailable';
  reason?: string;
  winner?: RatCoreRaceCandidate | null;
  candidates?: RatCoreRaceCandidate[];
  case_report?: CaseReport;
}

export interface RatCoreHandoffResponse {
  ok: boolean;
  available: boolean;
  new_chat_id?: string;
  summary: string;
  tokens_before: number;
  tokens_after: number;
  used_ollama: boolean;
  reason?: string;
}

export interface RatCoreProposalResponse {
  ok: boolean;
  available: boolean;
  proposal_path?: string;
  content?: string;
  reason?: string;
}

export interface DiffStats {
  files: number;
  additions: number;
  deletions: number;
}

export interface RatCoreUndoResponse {
  ok: boolean;
  applied: boolean;
  message: string;
}

export function computeDiffStats(diffText: string | null | undefined): DiffStats {
  if (!diffText || !diffText.trim()) {
    return { files: 0, additions: 0, deletions: 0 };
  }
  const files = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/.+ b\/(.+)$/.exec(line);
      files.add(match ? match[1] : line);
    } else if (line.startsWith('+++ b/')) {
      files.add(line.slice(6));
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }
  return { files: files.size, additions, deletions };
}

export async function requestUndoPatch(
  patch: string,
  apply: boolean
): Promise<RatCoreUndoResponse> {
  try {
    const resp = await fetch('/api/rat-core/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch, apply }),
    });
    const data = (await resp.json().catch(() => null)) as Partial<RatCoreUndoResponse> | null;
    if (!data) {
      return { ok: false, applied: false, message: `HTTP ${resp.status}` };
    }
    return {
      ok: Boolean(data.ok),
      applied: Boolean(data.applied),
      message: typeof data.message === 'string' && data.message ? data.message : 'Undo request failed.',
    };
  } catch (err) {
    return {
      ok: false,
      applied: false,
      message: err instanceof Error ? err.message : 'Could not reach local undo bridge.',
    };
  }
}

const VALID_LANES_SET = new Set<string>(RAT_CORE_LANES);

export function isValidRatCoreAgent(value: string): value is RatCoreAgentName {
  return VALID_LANES_SET.has(value);
}

export function mapVitalsLevelToHealth(level: 'green' | 'yellow' | 'red'): ChatHealthState {
  if (level === 'red') return 'rot';
  if (level === 'yellow') return 'drifting';
  return 'ok';
}

export function computeOverallHealth(sessions: SessionVitalsItem[]): ChatHealthState {
  let worst: ChatHealthState = 'ok';
  for (const s of sessions) {
    const h = mapVitalsLevelToHealth(s.level);
    if (h === 'rot') return 'rot';
    if (h === 'drifting') worst = 'drifting';
  }
  return worst;
}

export function formatTokensCompact(tokens: number | null | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '—';
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1)}k`;
  }
  return String(Math.round(tokens));
}

export function formatQuotaCompact(rt: RuntimeStatusItem | null | undefined): string {
  if (!rt) return 'core offline';
  if (!rt.available) return 'off';
  if (rt.quota_source === 'unlimited') return '∞ local';
  const tilde = rt.quota_source === 'estimated' ? '~' : '';
  const parts: string[] = [];
  if (typeof rt.d7_rem === 'number' && Number.isFinite(rt.d7_rem)) {
    parts.push(`7d ${tilde}${Math.round(rt.d7_rem)}%`);
  }
  if (typeof rt.h5_rem === 'number' && Number.isFinite(rt.h5_rem)) {
    parts.push(`5h ${tilde}${Math.round(rt.h5_rem)}%`);
  }
  if (parts.length > 0) return parts.join(' · ');
  return rt.healthy ? 'ready' : rt.note || 'limited';
}

export function formatVitalsCompact(vitals: RatCoreVitals | null): string {
  if (!vitals || !vitals.available || vitals.sessions.length === 0) {
    return 'no session';
  }
  return vitals.sessions
    .map((s) => `${s.source === 'claude' ? 'C' : 'A'}:${Math.round(s.remaining_pct)}%`)
    .join(' · ');
}

export function resolveActiveRuntime(
  status: RatCoreStatus | null,
  pinnedLane: RatCoreLaneSelection
): RuntimeStatusItem | null {
  if (!status || status.runtimes.length === 0) return null;
  if (pinnedLane !== 'auto') {
    const exact = status.runtimes.find((r) => r.name === pinnedLane);
    if (exact) return exact;
    if (pinnedLane === 'agy-cheap' || pinnedLane === 'agy-orch') {
      return status.runtimes.find((r) => r.name === 'agy-gemini') ?? null;
    }
    return null;
  }
  if (status.route?.agent) {
    const exact = status.runtimes.find((r) => r.name === status.route?.agent);
    if (exact) return exact;
    const lookup =
      status.route.agent === 'agy-cheap' || status.route.agent === 'agy-orch'
        ? 'agy-gemini'
        : status.route.agent;
    const matched = status.runtimes.find((r) => r.name === lookup);
    if (matched) return matched;
  }
  return status.runtimes.find((r) => r.available && r.healthy) ?? status.runtimes[0] ?? null;
}

export function validateRaceLanes(
  lanes: string[]
): { ok: true; lanes: RatCoreAgentName[] } | { ok: false; error: string } {
  const unique: RatCoreAgentName[] = [];
  for (const raw of lanes) {
    const clean = raw.trim().toLowerCase();
    if (!isValidRatCoreAgent(clean)) {
      return { ok: false, error: `Invalid lane "${raw}".` };
    }
    if (!unique.includes(clean)) {
      unique.push(clean);
    }
  }
  if (unique.length < 2) {
    return { ok: false, error: 'Select at least 2 agents to run a race.' };
  }
  if (unique.length > 4) {
    return { ok: false, error: 'Maximum 4 agents per race.' };
  }
  return { ok: true, lanes: unique };
}

function asNumberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asVerdict(v: unknown): VerifierVerdictStatus {
  if (v === 'verified' || v === 'low' || v === 'rejected') return v;
  return 'low';
}

function normalizeRatCoreChatHealth(raw: unknown): RatCoreChatHealth | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const level: ChatHealthState =
    obj.level === 'rot' ? 'rot' : obj.level === 'drifting' ? 'drifting' : 'ok';
  const validSyndromes = new Set([
    'healthy',
    'bloat',
    'sludge',
    'thrashing',
    'spinning',
    'topic_shift',
  ]);
  const syndrome = (
    typeof obj.syndrome === 'string' && validSyndromes.has(obj.syndrome)
      ? obj.syndrome
      : 'healthy'
  ) as RatCoreHealthSyndrome;
  return {
    level,
    score: Math.max(0, Math.min(100, Math.round(Number(obj.score) || 100))),
    syndrome,
    reason: typeof obj.reason === 'string' ? obj.reason : '',
    prescription: typeof obj.prescription === 'string' ? obj.prescription : '',
    recommended_cmd: typeof obj.recommended_cmd === 'string' ? obj.recommended_cmd : '',
    burn_per_turn: Math.max(0, Math.round(Number(obj.burn_per_turn) || 0)),
    est_turns_left: asNumberOrNull(obj.est_turns_left),
    signal_pct: Math.max(0, Math.min(100, Math.round(Number(obj.signal_pct) || 100))),
    cache_hit_pct: asNumberOrNull(obj.cache_hit_pct),
    turn_count: Math.max(0, Math.round(Number(obj.turn_count) || 0)),
    tokens_used: Math.max(0, Math.round(Number(obj.tokens_used) || 0)),
    token_cap: Math.max(1, Math.round(Number(obj.token_cap) || 180_000)),
  };
}

function normalizeRatCoreDietSavings(raw: unknown): RatCoreDietSavings | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const lean = Math.max(0, Math.round(Number(obj.lean_saved_tokens) || 0));
  const cache = Math.max(0, Math.round(Number(obj.cache_read_tokens) || 0));
  const slc = Math.max(0, Math.round(Number(obj.slice_saved_tokens) || 0));
  const rad = Math.max(0, Math.round(Number(obj.radar_saved_tokens) || 0));
  const loc = Math.max(0, Math.round(Number(obj.local_intercept_saved_tokens) || 0));
  const ho = Math.max(0, Math.round(Number(obj.handoff_saved_tokens) || 0));
  const total = Math.max(
    lean + cache + slc + rad + loc + ho,
    Math.round(Number(obj.total_saved_tokens) || 0)
  );
  return {
    lean_saved_tokens: lean,
    cache_read_tokens: cache,
    slice_saved_tokens: slc,
    radar_saved_tokens: rad,
    local_intercept_saved_tokens: loc,
    handoff_saved_tokens: ho,
    total_saved_tokens: total,
  };
}

export function normalizeRatCoreStatus(raw: unknown): RatCoreStatus {
  if (!raw || typeof raw !== 'object') {
    return {
      available: false,
      reason: 'rat_core did not respond',
      auto_triage: true,
      local_model: 'qwen3:4b-instruct',
      credits: null,
      lean_mode: true,
      assist_mode: true,
      chat_health: null,
      diet_savings: null,
      route: null,
      runtimes: [],
    };
  }
  const obj = raw as Record<string, unknown>;
  const runtimesRaw = Array.isArray(obj.runtimes) ? obj.runtimes : [];
  const runtimes: RuntimeStatusItem[] = runtimesRaw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((r) => ({
      name: typeof r.name === 'string' ? r.name : 'unknown',
      available: Boolean(r.available),
      healthy: Boolean(r.healthy),
      note: typeof r.note === 'string' ? r.note : '',
      d7_rem: asNumberOrNull(r.d7_rem),
      h5_rem: asNumberOrNull(r.h5_rem),
      quota_source:
        r.quota_source === 'exact' ||
        r.quota_source === 'estimated' ||
        r.quota_source === 'unlimited' ||
        r.quota_source === 'api'
          ? r.quota_source
          : 'none',
      quota_age_seconds: asNumberOrNull(r.quota_age_seconds),
    }));

  const routeObj =
    obj.route && typeof obj.route === 'object' ? (obj.route as Record<string, unknown>) : null;

  return {
    available: Boolean(obj.available),
    reason: typeof obj.reason === 'string' ? obj.reason : undefined,
    auto_triage: obj.auto_triage !== false,
    local_model: typeof obj.local_model === 'string' ? obj.local_model : 'qwen3:4b-instruct',
    credits: asNumberOrNull(obj.credits),
    lean_mode: obj.lean_mode !== false,
    assist_mode: obj.assist_mode !== false,
    chat_health: normalizeRatCoreChatHealth(obj.chat_health),
    diet_savings: normalizeRatCoreDietSavings(obj.diet_savings),
    route:
      routeObj && typeof routeObj.agent === 'string'
        ? {
            agent: routeObj.agent,
            reason: typeof routeObj.reason === 'string' ? routeObj.reason : '',
            triaged_local: Boolean(routeObj.triaged_local),
          }
        : null,
    runtimes,
  };
}

export function normalizeRatCoreVitals(raw: unknown): RatCoreVitals {
  if (!raw || typeof raw !== 'object') {
    return {
      available: false,
      reason: 'vitals unavailable',
      sessions: [],
      claude_limits: null,
      overall: 'ok',
    };
  }
  const obj = raw as Record<string, unknown>;
  const rawSessions = Array.isArray(obj.sessions) ? obj.sessions : [];
  const sessions: SessionVitalsItem[] = rawSessions
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
    .map((s) => ({
      source: s.source === 'antigravity' ? 'antigravity' : 'claude',
      context_tokens: Number(s.context_tokens) || 0,
      context_limit: Math.max(1, Number(s.context_limit) || 200000),
      context_pct: Number(s.context_pct) || 0,
      remaining_pct: Number(s.remaining_pct) || 0,
      compactions: Number(s.compactions) || 0,
      corrections: Number(s.corrections) || 0,
      level: s.level === 'red' || s.level === 'yellow' ? s.level : 'green',
    }));

  const limitsRaw =
    obj.claude_limits && typeof obj.claude_limits === 'object'
      ? (obj.claude_limits as Record<string, unknown>)
      : null;

  return {
    available: Boolean(obj.available),
    reason: typeof obj.reason === 'string' ? obj.reason : undefined,
    sessions,
    claude_limits: limitsRaw
      ? {
          h5_rem: asNumberOrNull(limitsRaw.h5_rem),
          d7_rem: asNumberOrNull(limitsRaw.d7_rem),
        }
      : null,
    overall: computeOverallHealth(sessions),
  };
}

export function normalizeRatCoreHistory(raw: unknown): RatCoreHistoryResponse {
  if (!raw || typeof raw !== 'object') {
    return { available: false, entries: [], reason: 'history unavailable' };
  }
  const obj = raw as Record<string, unknown>;
  const rawEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const entries: RunLogEntryItem[] = rawEntries
    .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
    .map((e) => ({
      task_id: typeof e.task_id === 'string' ? e.task_id : 'unknown',
      agent: typeof e.agent === 'string' ? e.agent : 'unknown',
      version: typeof e.version === 'string' ? e.version : '',
      tokens: asNumberOrNull(e.tokens),
      seconds: Number(e.seconds) || 0,
      verdict: asVerdict(e.verdict),
      raw_log_paths: Array.isArray(e.raw_log_paths)
        ? e.raw_log_paths.filter((p): p is string => typeof p === 'string')
        : [],
      timestamp: typeof e.timestamp === 'string' ? e.timestamp : '',
    }));

  return {
    available: Boolean(obj.available),
    reason: typeof obj.reason === 'string' ? obj.reason : undefined,
    entries,
  };
}

export function normalizeRatCoreEvolve(raw: unknown): RatCoreEvolveReport {
  if (!raw || typeof raw !== 'object') {
    return {
      available: false,
      reason: 'evolve unavailable',
      total_runs: 0,
      by_agent: [],
      corrected_count: 0,
      wasted_cloud_count: 0,
      recommendations: [],
    };
  }
  const obj = raw as Record<string, unknown>;
  const byAgentObj =
    obj.by_agent && typeof obj.by_agent === 'object'
      ? (obj.by_agent as Record<string, Record<string, unknown>>)
      : {};

  const by_agent: EvolveAgentStat[] = Object.entries(byAgentObj).map(([agent, st]) => ({
    agent,
    runs: Number(st?.runs) || 0,
    verified_pct: Number(st?.verified_pct) || 0,
    rejected: Number(st?.rejected) || 0,
    avg_seconds: Number(st?.avg_seconds) || 0,
    avg_tokens: Number(st?.avg_tokens) || 0,
  }));

  return {
    available: Boolean(obj.available),
    reason: typeof obj.reason === 'string' ? obj.reason : undefined,
    total_runs: Number(obj.total_runs) || 0,
    by_agent,
    corrected_count: Number(obj.corrected_count) || 0,
    wasted_cloud_count: Number(obj.wasted_cloud_count) || 0,
    recommendations: Array.isArray(obj.recommendations)
      ? obj.recommendations.filter((r): r is string => typeof r === 'string')
      : [],
  };
}

export function normalizeRatCoreRunResponse(raw: unknown): RatCoreRunResponse {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, available: false, mode: 'unavailable', reason: 'no response received' };
  }
  const obj = raw as Record<string, unknown>;
  const normalizeCand = (c: Record<string, unknown>): RatCoreRaceCandidate => ({
    task_id: typeof c.task_id === 'string' ? c.task_id : '',
    agent: typeof c.agent === 'string' ? c.agent : 'unknown',
    version: typeof c.version === 'string' ? c.version : '',
    verdict: asVerdict(c.verdict),
    exit_code: Number(c.exit_code) || 0,
    seconds: Number(c.seconds) || 0,
    tokens: asNumberOrNull(c.tokens),
    response: typeof c.response === 'string' ? c.response : '',
    diff: typeof c.diff === 'string' ? c.diff : '',
    unsupported_claims: Array.isArray(c.unsupported_claims)
      ? c.unsupported_claims.filter((x): x is string => typeof x === 'string')
      : [],
    is_winner: Boolean(c.is_winner),
  });

  const candidates = Array.isArray(obj.candidates)
    ? obj.candidates
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map(normalizeCand)
    : undefined;

  const winner =
    obj.winner && typeof obj.winner === 'object'
      ? normalizeCand(obj.winner as Record<string, unknown>)
      : null;

  const mode =
    obj.mode === 'race' ? 'race' : obj.mode === 'single' ? 'single' : 'unavailable';

  return {
    ok: Boolean(obj.ok),
    available: Boolean(obj.available),
    mode,
    reason: typeof obj.reason === 'string' ? obj.reason : undefined,
    winner,
    candidates,
    case_report:
      normalizeCaseReport(
        obj.case_report,
        winner?.task_id || `case-${Date.now().toString(36)}`,
        winner?.agent || 'rat_core'
      ) ?? undefined,
  };
}

export function normalizePrepaidQuota(raw: unknown): PrepaidQuotaSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.ok === false) {
    return null;
  }
  const balanceTokens = Math.max(10_000, Math.round(Number(obj.balanceTokens) || 250_000));
  const usedTokens = Math.max(0, Math.round(Number(obj.usedTokens) || 0));
  const remainingTokens = Math.max(0, balanceTokens - usedTokens);
  const usagePct = Math.min(100, Number(((usedTokens / balanceTokens) * 100).toFixed(1)));
  const level: 'healthy' | 'warning' | 'critical' =
    obj.level === 'critical' || usagePct >= 88
      ? 'critical'
      : obj.level === 'warning' || usagePct >= 65
        ? 'warning'
        : 'healthy';
  const rawBreakdown =
    obj.breakdown && typeof obj.breakdown === 'object'
      ? (obj.breakdown as Record<string, unknown>)
      : {};
  const recentEvents = Array.isArray(obj.recentEvents)
    ? obj.recentEvents
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .map((e) => ({
          timestamp: typeof e.timestamp === 'string' ? e.timestamp : '',
          source: (
            ['chat', 'agent', 'qa', 'translate', 'harness'].includes(String(e.source))
              ? String(e.source)
              : 'chat'
          ) as PrepaidQuotaEvent['source'],
          tokens: Math.max(0, Math.round(Number(e.tokens) || 0)),
          model: typeof e.model === 'string' ? e.model : 'gemini-4-hydrogen',
        }))
    : [];

  return {
    ok: true,
    usedTokens,
    balanceTokens,
    remainingTokens,
    usagePct,
    level,
    creditsRemaining: asNumberOrNull(obj.creditsRemaining),
    model: typeof obj.model === 'string' ? obj.model : 'gemini-4-hydrogen',
    hasGeminiKey: Boolean(obj.hasGeminiKey),
    breakdown: {
      chat: Math.max(0, Math.round(Number(rawBreakdown.chat) || 0)),
      agent: Math.max(0, Math.round(Number(rawBreakdown.agent) || 0)),
      qa: Math.max(0, Math.round(Number(rawBreakdown.qa) || 0)),
      translate: Math.max(0, Math.round(Number(rawBreakdown.translate) || 0)),
      harness: Math.max(0, Math.round(Number(rawBreakdown.harness) || 0)),
    },
    recentEvents,
    cycleStartedAt: typeof obj.cycleStartedAt === 'string' ? obj.cycleStartedAt : '',
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
  };
}

export async function fetchPrepaidQuota(): Promise<PrepaidQuotaSnapshot | null> {
  try {
    const resp = await fetch('/api/quota/prepaid');
    if (!resp.ok) return null;
    return normalizePrepaidQuota(await resp.json());
  } catch {
    return null;
  }
}

export async function updatePrepaidQuota(payload: {
  balanceTokens?: number;
  topUpTokens?: number;
  resetUsage?: boolean;
}): Promise<PrepaidQuotaSnapshot | null> {
  try {
    const resp = await fetch('/api/quota/prepaid', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) return null;
    return normalizePrepaidQuota(await resp.json());
  } catch {
    return null;
  }
}

export async function requestRatCoreTrim(): Promise<RatCoreTrimResponse> {
  try {
    const resp = await fetch('/api/rat-core/trim', { method: 'POST' });
    const data = (await resp.json().catch(() => null)) as Partial<RatCoreTrimResponse> | null;
    if (!data) {
      return {
        ok: false,
        available: false,
        tokens_before: 0,
        tokens_after: 0,
        saved: 0,
        reason: `HTTP ${resp.status}`,
      };
    }
    return {
      ok: Boolean(data.ok),
      available: Boolean(data.available),
      chat_id: typeof data.chat_id === 'string' ? data.chat_id : undefined,
      tokens_before: Math.max(0, Math.round(Number(data.tokens_before) || 0)),
      tokens_after: Math.max(0, Math.round(Number(data.tokens_after) || 0)),
      saved: Math.max(0, Math.round(Number(data.saved) || 0)),
      reason: typeof data.reason === 'string' ? data.reason : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      available: false,
      tokens_before: 0,
      tokens_after: 0,
      saved: 0,
      reason: err instanceof Error ? err.message : 'Could not reach /api/rat-core/trim.',
    };
  }
}

export async function fetchRatCoreModels(agent: string): Promise<RatCoreModelOption[]> {
  try {
    const resp = await fetch(`/api/rat-core/models?agent=${encodeURIComponent(agent)}`);
    if (!resp.ok) return [];
    const data = (await resp.json()) as { ok?: boolean; models?: RatCoreModelOption[] };
    return Array.isArray(data.models) ? data.models : [];
  } catch {
    return [];
  }
}
