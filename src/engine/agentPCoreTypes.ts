import type { CaseReport, VerifierVerdictStatus } from './caseContract';
import type { TokenDietEvent } from './tokenDiet';

export const AGENT_P_CORE_LANES = [
  'agy-claude',
  'agy-gemini',
  'agy-orch',
  'agy-cheap',
  'claude',
  'gemini',
  'ollama',
] as const;

export type AgentPCoreAgentName = (typeof AGENT_P_CORE_LANES)[number];
export type AgentPCoreLaneSelection = 'auto' | AgentPCoreAgentName;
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
  eta_seconds?: number | null;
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

export type AgentPCoreHealthSyndrome =
  | 'healthy'
  | 'bloat'
  | 'sludge'
  | 'thrashing'
  | 'spinning'
  | 'topic_shift';

export interface AgentPCoreChatHealth {
  level: ChatHealthState;
  score: number;
  syndrome: AgentPCoreHealthSyndrome;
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

export interface AgentPCoreDietSavings {
  lean_saved_tokens: number;
  cache_read_tokens: number;
  dedup_saved_tokens: number;
  slice_saved_tokens: number;
  radar_saved_tokens: number;
  log_compress_saved_tokens: number;
  local_intercept_saved_tokens: number;
  handoff_saved_tokens: number;
  baseline_input_tokens: number;
  total_saved_tokens: number;
  diet_paused: boolean;
  recent_events: TokenDietEvent[];
}

export interface AgentPCoreModelOption {
  slug: string;
  label: string;
}

export interface AgentPCoreTrimResponse {
  ok: boolean;
  available: boolean;
  chat_id?: string;
  tokens_before: number;
  tokens_after: number;
  saved: number;
  reason?: string;
}

export interface AgentPCoreStatus {
  available: boolean;
  reason?: string;
  auto_triage: boolean;
  local_model: string;
  credits: number | null;
  lean_mode?: boolean;
  assist_mode?: boolean;
  chat_health?: AgentPCoreChatHealth | null;
  diet_savings?: AgentPCoreDietSavings | null;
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

export interface AgentPCoreVitals {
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

export interface AgentPCoreHistoryResponse {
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

export interface AgentPCoreEvolveReport {
  available: boolean;
  reason?: string;
  total_runs: number;
  by_agent: EvolveAgentStat[];
  corrected_count: number;
  wasted_cloud_count: number;
  recommendations: string[];
}

export interface AgentPCoreRaceCandidate {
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

export interface AgentPCoreRunResponse {
  ok: boolean;
  available: boolean;
  mode: 'single' | 'race' | 'unavailable';
  reason?: string;
  winner?: AgentPCoreRaceCandidate | null;
  candidates?: AgentPCoreRaceCandidate[];
  case_report?: CaseReport;
}

export interface AgentPCoreHandoffResponse {
  ok: boolean;
  available: boolean;
  new_chat_id?: string;
  summary: string;
  tokens_before: number;
  tokens_after: number;
  used_ollama: boolean;
  reason?: string;
}

export interface AgentPCoreProposalResponse {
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

export interface AgentPCoreUndoResponse {
  ok: boolean;
  applied: boolean;
  message: string;
}
