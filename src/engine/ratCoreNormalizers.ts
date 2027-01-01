import type { VerifierVerdictStatus } from './caseContract';
import { normalizeCaseReport } from './caseContract';
import {
  RAT_CORE_LANES,
  type ChatHealthState,
  type DiffStats,
  type EvolveAgentStat,
  type PrepaidQuotaEvent,
  type PrepaidQuotaSnapshot,
  type RatCoreAgentName,
  type RatCoreChatHealth,
  type RatCoreDietSavings,
  type RatCoreEvolveReport,
  type RatCoreHealthSyndrome,
  type RatCoreHistoryResponse,
  type RatCoreLaneSelection,
  type RatCoreRaceCandidate,
  type RatCoreRunResponse,
  type RatCoreStatus,
  type RatCoreVitals,
  type RunLogEntryItem,
  type RuntimeStatusItem,
  type SessionVitalsItem,
} from './ratCoreTypes';
import type { DietStrategyId, TokenDietEvent } from './tokenDiet';

/**
 * Why a call failed. rat's own replies say `reason`; the server's guards (API token 401, host 403, 413, 415) and its
 * JSON error handler say `error`. Reading only `reason` showed "No output returned from rat." for those.
 */
function reasonOf(obj: Record<string, unknown>): string | undefined {
  if (typeof obj.reason === 'string' && obj.reason) return obj.reason;
  if (typeof obj.error === 'string' && obj.error) return obj.error;
  return undefined;
}

const VALID_LANES_SET = new Set<string>(RAT_CORE_LANES);

export function computeDiffStats(diffText: string | null | undefined): DiffStats {
  if (!diffText || !diffText.trim()) {
    return { files: 0, additions: 0, deletions: 0 };
  }
  const files = new Set<string>();
  let additions = 0;
  let deletions = 0;
  // Inside a hunk, "--- x" and "+++ x" are a removed "-- x" / added "++ x" line,
  // not file headers.
  let inHunk = false;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      const match = /^diff --git a\/.+ b\/(.+)$/.exec(line);
      files.add(match ? match[1] : line);
    } else if (line.startsWith('@@')) {
      inHunk = true;
    } else if (inHunk && line.startsWith('+')) {
      additions += 1;
    } else if (inHunk && line.startsWith('-')) {
      deletions += 1;
    } else if (!inHunk && line.startsWith('+++ b/')) {
      // git ends the name with a TAB when it holds a space.
      files.add(line.slice(6).replace(/\t$/, ''));
    } else if (!inHunk && line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (!inHunk && line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }
  return { files: files.size, additions, deletions };
}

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
  const whole = Math.round(tokens);
  if (whole >= 999_500) {
    return `${(whole / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (whole >= 1000) {
    return `${(whole / 1000).toFixed(whole >= 10000 ? 0 : 1)}k`;
  }
  return String(whole);
}

export function formatQuotaEtaCompact(etaSeconds: number | null | undefined): string | null {
  if (typeof etaSeconds !== 'number' || !Number.isFinite(etaSeconds) || etaSeconds <= 0) {
    return null;
  }
  const mins = Math.round(etaSeconds / 60);
  if (mins < 1) return '<1m left';
  if (mins < 60) return `~${mins}m left`;
  const hours = etaSeconds / 3600;
  if (hours < 24) {
    return `~${hours < 10 ? hours.toFixed(1).replace(/\.0$/, '') : Math.round(hours)}h left`;
  }
  const days = Math.round(hours / 24);
  if (days > 14) return null;
  return `~${days}d left`;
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

function pctOr100(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 100;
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
    score: pctOr100(obj.score),
    syndrome,
    reason: reasonOf(obj) ?? '',
    prescription: typeof obj.prescription === 'string' ? obj.prescription : '',
    recommended_cmd: typeof obj.recommended_cmd === 'string' ? obj.recommended_cmd : '',
    burn_per_turn: Math.max(0, Math.round(Number(obj.burn_per_turn) || 0)),
    est_turns_left: asNumberOrNull(obj.est_turns_left),
    signal_pct: pctOr100(obj.signal_pct),
    cache_hit_pct: asNumberOrNull(obj.cache_hit_pct),
    turn_count: Math.max(0, Math.round(Number(obj.turn_count) || 0)),
    tokens_used: Math.max(0, Math.round(Number(obj.tokens_used) || 0)),
    token_cap: Math.max(1, Math.round(Number(obj.token_cap) || 180_000)),
  };
}

const VALID_DIET_STRATEGIES = new Set<DietStrategyId>([
  'cache_dedup',
  'code_slice',
  'log_compress',
  'compaction',
]);

export function normalizeRatCoreDietSavings(raw: unknown): RatCoreDietSavings | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const lean = Math.max(0, Math.round(Number(obj.lean_saved_tokens) || 0));
  const cache = Math.max(0, Math.round(Number(obj.cache_read_tokens) || 0));
  const dedup = Math.max(0, Math.round(Number(obj.dedup_saved_tokens) || 0));
  const slc = Math.max(0, Math.round(Number(obj.slice_saved_tokens) || 0));
  const rad = Math.max(0, Math.round(Number(obj.radar_saved_tokens) || 0));
  const logc = Math.max(0, Math.round(Number(obj.log_compress_saved_tokens) || 0));
  const loc = Math.max(0, Math.round(Number(obj.local_intercept_saved_tokens) || 0));
  const ho = Math.max(0, Math.round(Number(obj.handoff_saved_tokens) || 0));
  const baseline = Math.max(0, Math.round(Number(obj.baseline_input_tokens) || 0));
  const sum = lean + cache + dedup + slc + rad + logc + loc + ho;
  const total = Math.max(sum, Math.round(Number(obj.total_saved_tokens) || 0));

  const recent_events: TokenDietEvent[] = Array.isArray(obj.recent_events)
    ? obj.recent_events
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .map((e, idx) => {
          const rawStrat = String(e.strategy || 'code_slice') as DietStrategyId;
          const strategy: DietStrategyId = VALID_DIET_STRATEGIES.has(rawStrat)
            ? rawStrat
            : 'code_slice';
          return {
            id: typeof e.id === 'string' && e.id ? e.id : `ev-${idx}`,
            timestamp: typeof e.timestamp === 'string' ? e.timestamp : '',
            strategy,
            label: typeof e.label === 'string' ? e.label : 'context',
            original_tokens: Math.max(0, Math.round(Number(e.original_tokens) || 0)),
            compressed_tokens: Math.max(0, Math.round(Number(e.compressed_tokens) || 0)),
            saved_tokens: Math.max(0, Math.round(Number(e.saved_tokens) || 0)),
            language: typeof e.language === 'string' && e.language ? e.language : undefined,
            preview_note:
              typeof e.preview_note === 'string' && e.preview_note ? e.preview_note : undefined,
          };
        })
        .filter((e) => e.saved_tokens > 0)
        .slice(0, 20)
    : [];

  return {
    lean_saved_tokens: lean,
    cache_read_tokens: cache,
    dedup_saved_tokens: dedup,
    slice_saved_tokens: slc,
    radar_saved_tokens: rad,
    log_compress_saved_tokens: logc,
    local_intercept_saved_tokens: loc,
    handoff_saved_tokens: ho,
    baseline_input_tokens: baseline,
    total_saved_tokens: total,
    diet_paused: Boolean(obj.diet_paused),
    recent_events,
  };
}

const DEFAULT_LOCAL_MODEL = 'mesakh123/nemotron-3.5-bolt-abliterated:e4b';

export function normalizeRatCoreStatus(raw: unknown): RatCoreStatus {
  if (!raw || typeof raw !== 'object') {
    return {
      available: false,
      reason: 'rat did not respond',
      auto_triage: true,
      local_model: DEFAULT_LOCAL_MODEL,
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
      eta_seconds: asNumberOrNull(r.eta_seconds),
    }));

  const routeObj =
    obj.route && typeof obj.route === 'object' ? (obj.route as Record<string, unknown>) : null;

  return {
    available: Boolean(obj.available),
    reason: reasonOf(obj) ?? undefined,
    auto_triage: obj.auto_triage !== false,
    local_model: typeof obj.local_model === 'string' ? obj.local_model : DEFAULT_LOCAL_MODEL,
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
    reason: reasonOf(obj) ?? undefined,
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
    reason: reasonOf(obj) ?? undefined,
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
    reason: reasonOf(obj) ?? undefined,
    total_runs: Number(obj.total_runs) || 0,
    by_agent,
    corrected_count: Number(obj.corrected_count) || 0,
    wasted_cloud_count: Number(obj.wasted_cloud_count) || 0,
    recommendations: Array.isArray(obj.recommendations)
      ? obj.recommendations.filter((r): r is string => typeof r === 'string')
      : [],
  };
}

export function normalizeRatCoreRunResponse(
  raw: unknown,
  context: { httpStatus?: number; streamed?: boolean } = {}
): RatCoreRunResponse {
  if (!raw || typeof raw !== 'object') {
    // Say what came back: an error page's status, or a stream cut before its result.
    const { httpStatus, streamed } = context;
    const reason =
      httpStatus !== undefined && (httpStatus < 200 || httpStatus >= 300)
        ? `the server answered HTTP ${httpStatus} without a run result`
        : streamed
          ? 'the run stream ended before rat sent a result (the server may have stopped or restarted)'
          : 'no response received';
    return { ok: false, available: false, mode: 'unavailable', reason };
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
    reason: reasonOf(obj) ?? undefined,
    winner,
    candidates,
    case_report:
      normalizeCaseReport(
        obj.case_report,
        winner?.task_id || `case-${Date.now().toString(36)}`,
        winner?.agent || 'rat'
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
