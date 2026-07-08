/**
 * TypeScript bindings and builders for the Agent-P Case Contract (`case_brief` / `case_report`).
 * Matches `docs/schemas/case_brief.schema.json` and `docs/schemas/case_report.schema.json`.
 */

export type CaseSource = 'agent_p_ui' | 'cli';
export type CaseReportStatus = 'solved' | 'partial' | 'failed';
export type VerifierVerdictStatus = 'verified' | 'low' | 'rejected';

export interface CaseEvidenceItem {
  path: string;
  excerpt: string;
  score: number;
}

export interface CaseBudget {
  max_steps: number;
  max_seconds: number;
  max_tokens: number;
}

export interface CaseConsent {
  approved_by_user: boolean;
  preview_hash: string;
}

export interface CaseBrief {
  case_id: string;
  created_at: string;
  source: CaseSource;
  question: string;
  evidence: CaseEvidenceItem[];
  attempts_tried: string[];
  budget: CaseBudget;
  consent: CaseConsent;
}

export interface CaseClaim {
  text: string;
  evidence_refs: string[];
}

export interface CaseAgentUsage {
  name: string;
  version: string;
}

export interface CaseCost {
  tokens: number;
  seconds: number;
  agents: CaseAgentUsage[];
}

export interface CaseVerifierVerdict {
  status: VerifierVerdictStatus;
  unsupported_claims: string[];
}

export interface CaseReport {
  case_id: string;
  status: CaseReportStatus;
  answer: string;
  claims: CaseClaim[];
  cost: CaseCost;
  verifier_verdict: CaseVerifierVerdict;
}

export interface BuildCaseBriefOptions {
  question: string;
  evidence?: CaseEvidenceItem[];
  attemptsTried?: string[];
  budget?: Partial<CaseBudget>;
  approvedByUser?: boolean;
  source?: CaseSource;
  now?: Date;
  caseId?: string;
}

/**
 * Deterministic 32-bit FNV-1a hex digest for browser & Node environments (no crypto dependency).
 */
export function computePreviewHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `sha0-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildCaseBrief(opts: BuildCaseBriefOptions): CaseBrief {
  const question = opts.question.trim() || 'untitled task';
  const now = opts.now ?? new Date();
  const createdAt = now.toISOString();
  const evidence: CaseEvidenceItem[] = (opts.evidence ?? []).map((item) => ({
    path: item.path.trim() || 'workspace',
    excerpt: item.excerpt.slice(0, 320),
    score: Number.isFinite(item.score) ? Number(item.score) : 0,
  }));

  const hashSeed = `${question}|${evidence.map((e) => e.path).join(',')}`;
  const previewHash = computePreviewHash(hashSeed);
  const caseId =
    opts.caseId?.trim() ||
    `case-${now.getTime().toString(36)}-${previewHash.slice(-4)}`;

  return {
    case_id: caseId,
    created_at: createdAt,
    source: opts.source ?? 'agent_p_ui',
    question,
    evidence,
    attempts_tried: (opts.attemptsTried ?? []).filter((a) => a.trim().length > 0),
    budget: {
      max_steps: Math.max(1, Math.round(opts.budget?.max_steps ?? 8)),
      max_seconds: Math.max(1, Number(opts.budget?.max_seconds ?? 120)),
      max_tokens: Math.max(1, Math.round(opts.budget?.max_tokens ?? 16000)),
    },
    consent: {
      approved_by_user: opts.approvedByUser ?? true,
      preview_hash: previewHash,
    },
  };
}

function normalizeVerdictStatus(raw: unknown): VerifierVerdictStatus {
  if (raw === 'verified' || raw === 'low' || raw === 'rejected') return raw;
  return 'low';
}

function normalizeReportStatus(raw: unknown): CaseReportStatus {
  if (raw === 'solved' || raw === 'partial' || raw === 'failed') return raw;
  return 'partial';
}

export function normalizeCaseReport(
  raw: unknown,
  fallbackCaseId: string,
  fallbackAgent = 'local-harness-stub'
): CaseReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const answer = typeof obj.answer === 'string' ? obj.answer.trim() : '';
  if (!answer && typeof obj.status !== 'string') return null;

  const rawClaims = Array.isArray(obj.claims) ? obj.claims : [];
  const claims: CaseClaim[] = [];
  for (const c of rawClaims) {
    if (!c || typeof c !== 'object') continue;
    const item = c as Record<string, unknown>;
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    const refs = Array.isArray(item.evidence_refs)
      ? item.evidence_refs.filter(
          (r): r is string => typeof r === 'string' && r.trim().length > 0
        )
      : [];
    if (text && refs.length > 0) {
      claims.push({ text, evidence_refs: refs });
    }
  }

  const rawCost =
    obj.cost && typeof obj.cost === 'object' ? (obj.cost as Record<string, unknown>) : {};
  const rawAgents = Array.isArray(rawCost.agents) ? rawCost.agents : [];
  const agents: CaseAgentUsage[] = rawAgents
    .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
    .map((a) => ({
      name:
        typeof a.name === 'string' && a.name.trim() ? a.name.trim() : fallbackAgent,
      version:
        typeof a.version === 'string' && a.version.trim() ? a.version.trim() : 'v0',
    }));

  const rawVerdict =
    obj.verifier_verdict && typeof obj.verifier_verdict === 'object'
      ? (obj.verifier_verdict as Record<string, unknown>)
      : {};
  const unsupportedClaims = Array.isArray(rawVerdict.unsupported_claims)
    ? rawVerdict.unsupported_claims.filter(
        (u): u is string => typeof u === 'string' && u.trim().length > 0
      )
    : [];

  return {
    case_id:
      typeof obj.case_id === 'string' && obj.case_id.trim()
        ? obj.case_id.trim()
        : fallbackCaseId,
    status: normalizeReportStatus(obj.status),
    answer,
    claims,
    cost: {
      tokens: Math.max(0, Math.round(Number(rawCost.tokens) || 0)),
      seconds: Math.max(0, Number(Number(rawCost.seconds || 0).toFixed(2))),
      agents: agents.length > 0 ? agents : [{ name: fallbackAgent, version: 'v0' }],
    },
    verifier_verdict: {
      status: normalizeVerdictStatus(rawVerdict.status),
      unsupported_claims: unsupportedClaims,
    },
  };
}

export function formatVerifierLabel(status: VerifierVerdictStatus): string {
  switch (status) {
    case 'verified':
      return 'verified';
    case 'low':
      return 'low evidence';
    case 'rejected':
      return 'rejected';
  }
}
