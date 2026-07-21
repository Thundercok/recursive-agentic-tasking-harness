import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import { MODEL, webStateFile } from './env.ts';
import { getGeminiApiKey } from './gemini.ts';

export type PrepaidUsageSource = 'chat' | 'agent' | 'qa' | 'translate';

export interface PrepaidUsageEvent {
  timestamp: string;
  source: PrepaidUsageSource;
  tokens: number;
  model: string;
}

interface PrepaidQuotaDiskState {
  balanceTokens: number;
  usedTokens: number;
  breakdown: Record<PrepaidUsageSource, number>;
  recentEvents: PrepaidUsageEvent[];
  cycleStartedAt: string;
  /** Set by "Reset usage": only rat run-log calls from then on count toward the meter. */
  usageResetAt?: string;
  updatedAt: string;
}

export interface WorkspaceDiskPayload {
  version: 1;
  updatedAt: string;
  projects: unknown[];
  activeProjectId: string | null;
  conversations: unknown[];
  activeConversationId: string | null;
  notes: unknown[];
  enabledToolIds: string[];
}

export interface LocalStoreDeps {
  hasRatCore: boolean;
  runRatCorePython: <T = Record<string, unknown>>(
    script: string,
    stdinPayload?: unknown,
    timeoutMs?: number
  ) => Promise<{ ok: true; data: T } | { ok: false; reason: string }>;
  /** Tests point the prepaid ledger at a temp file; production uses .rat_prepaid_quota.json in the repo root. */
  prepaidQuotaFile?: string;
}

const PREPAID_QUOTA_FILE = webStateFile('.rat_prepaid_quota.json');
const WORKSPACE_STORE_FILE = webStateFile('.rat_workspace.json');
const MAX_WORKSPACE_BYTES = 8 * 1024 * 1024; // 8 MB safety ceiling

function prepaidBalanceFromEnv(env: NodeJS.ProcessEnv): number | null {
  const raw = env.RAT_PREPAID_BALANCE_TOKENS?.trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 10_000 && n <= 50_000_000 ? Math.round(n) : null;
}

/** A value the meter cannot use was replaced by 250000 without a word. */
export function prepaidBalanceEnvProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.RAT_PREPAID_BALANCE_TOKENS?.trim();
  if (!raw || prepaidBalanceFromEnv(env) !== null) return null;
  return `RAT_PREPAID_BALANCE_TOKENS="${raw}" is not a whole number of tokens between 10000 and 50000000, so the prepaid meter starts at 250000.`;
}

const DEFAULT_PREPAID_BALANCE = prepaidBalanceFromEnv(process.env) ?? 250_000;

function writeJsonAtomic(filePath: string, data: unknown): void {
  const serialized = JSON.stringify(data, null, 2);
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmp, serialized, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

// ── Prepaid Quota Ledger ──

function createInitialPrepaidState(): PrepaidQuotaDiskState {
  const nowIso = new Date().toISOString();
  return {
    balanceTokens: DEFAULT_PREPAID_BALANCE,
    usedTokens: 0,
    breakdown: { chat: 0, agent: 0, qa: 0, translate: 0 },
    recentEvents: [],
    cycleStartedAt: nowIso,
    updatedAt: nowIso,
  };
}

function loadPrepaidQuotaDisk(file: string = PREPAID_QUOTA_FILE): PrepaidQuotaDiskState {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return createInitialPrepaidState();
  }
  try {
    const raw = JSON.parse(text) as Partial<PrepaidQuotaDiskState>;
    const base = createInitialPrepaidState();
    const balanceTokens =
      typeof raw.balanceTokens === 'number' && Number.isFinite(raw.balanceTokens) && raw.balanceTokens >= 10_000
        ? Math.round(raw.balanceTokens)
        : base.balanceTokens;
    const usedTokens =
      typeof raw.usedTokens === 'number' && Number.isFinite(raw.usedTokens) && raw.usedTokens >= 0
        ? Math.round(raw.usedTokens)
        : 0;
    const b = (raw.breakdown ?? {}) as Partial<Record<PrepaidUsageSource, number>>;
    const recentEvents = Array.isArray(raw.recentEvents)
      ? raw.recentEvents
          .filter((e): e is PrepaidUsageEvent => Boolean(e && typeof e === 'object' && typeof e.tokens === 'number'))
          .slice(-12)
      : [];
    return {
      balanceTokens,
      usedTokens,
      breakdown: {
        chat: Math.max(0, Math.round(Number(b.chat) || 0)),
        agent: Math.max(0, Math.round(Number(b.agent) || 0)),
        qa: Math.max(0, Math.round(Number(b.qa) || 0)),
        translate: Math.max(0, Math.round(Number(b.translate) || 0)),
      },
      recentEvents,
      cycleStartedAt: typeof raw.cycleStartedAt === 'string' ? raw.cycleStartedAt : base.cycleStartedAt,
      ...(typeof raw.usageResetAt === 'string' ? { usageResetAt: raw.usageResetAt } : {}),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt,
    };
  } catch {
    // The next save replaces it with a fresh meter: keep the old one first.
    keepUnreadableCopy(file, text, 'Prepaid quota file');
    return createInitialPrepaidState();
  }
}

function savePrepaidQuotaDisk(state: PrepaidQuotaDiskState, file: string = PREPAID_QUOTA_FILE): void {
  try {
    writeJsonAtomic(file, state);
  } catch {
    // Ignore write failure on read-only environments
  }
}

export function recordPrepaidUsage(
  source: PrepaidUsageSource,
  tokens: number,
  model: string = MODEL
): void {
  const cleanTokens = Math.max(0, Math.round(tokens));
  if (cleanTokens <= 0) return;
  const state = loadPrepaidQuotaDisk();
  const nowIso = new Date().toISOString();
  state.usedTokens += cleanTokens;
  state.breakdown[source] = (state.breakdown[source] || 0) + cleanTokens;
  state.recentEvents = [
    ...state.recentEvents.slice(-11),
    { timestamp: nowIso, source, tokens: cleanTokens, model },
  ];
  state.updatedAt = nowIso;
  savePrepaidQuotaDisk(state);
}

// ── Local Workspace Store (.rat_workspace.json) ──

function normalizeWorkspacePayload(raw: unknown): WorkspaceDiskPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  // No count caps: cutting arrays here deleted the oldest threads and notes on every save. The 12 MB body limit
  // bounds the file, and an oversized save fails visibly (413) instead.
  const projects = Array.isArray(obj.projects) ? obj.projects : null;
  const conversations = Array.isArray(obj.conversations) ? obj.conversations : null;
  const notes = Array.isArray(obj.notes) ? obj.notes : [];
  if (!projects || !conversations) return null;

  const enabledToolIds = Array.isArray(obj.enabledToolIds)
    ? obj.enabledToolIds
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0 && id.length <= 48)
        .slice(0, 24)
    : ['documents', 'notes', 'translate'];

  return {
    version: 1,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt : new Date().toISOString(),
    projects,
    activeProjectId: typeof obj.activeProjectId === 'string' ? obj.activeProjectId : null,
    conversations,
    activeConversationId: typeof obj.activeConversationId === 'string' ? obj.activeConversationId : null,
    notes,
    enabledToolIds,
  };
}

/** True when an earlier `<file>.unreadable-*` copy already holds exactly this text. */
function alreadyKept(file: string, raw: string): boolean {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.unreadable-`;
  const size = Buffer.byteLength(raw, 'utf8');
  try {
    return fs.readdirSync(dir).some((name) => {
      if (!name.startsWith(prefix)) return false;
      const p = path.join(dir, name);
      try {
        return fs.statSync(p).size === size && fs.readFileSync(p, 'utf8') === raw;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/**
 * Before a state file that cannot be parsed is read as empty (and then saved over), keep a copy beside
 * it, named `<file>.unreadable-<time>`, where it can still be recovered by hand. One copy per content.
 */
export function keepUnreadableCopy(file: string, raw: string, what: string): void {
  if (!raw.trim() || alreadyKept(file, raw)) return;
  const backup = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
    console.error(`${what} could not be read; kept a copy at ${backup}`);
  } catch (err) {
    console.error(`${what} could not be read, and keeping a copy failed:`, err);
  }
}

/**
 * Reads the workspace file. A file that exists but cannot be read as a workspace reads as missing, and the
 * browser then saves its own copy over it; so first keep the unreadable file beside it, named
 * `<file>.unreadable-<time>`, where it can still be recovered by hand.
 */
export function readWorkspaceFile(file: string): WorkspaceDiskPayload | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let normalized: WorkspaceDiskPayload | null = null;
  try {
    normalized = normalizeWorkspacePayload(JSON.parse(raw));
  } catch {
    normalized = null;
  }
  if (normalized === null) keepUnreadableCopy(file, raw, 'Workspace file');
  return normalized;
}

function readWorkspaceDisk(): WorkspaceDiskPayload | null {
  return readWorkspaceFile(WORKSPACE_STORE_FILE);
}

const MIN_BALANCE = 10_000;
const MAX_BALANCE = 50_000_000;

function prepaidUpdateProblem(body: { balanceTokens?: unknown; topUpTokens?: unknown; resetUsage?: unknown }): string | null {
  const { balanceTokens, topUpTokens, resetUsage } = body;
  if (balanceTokens !== undefined) {
    if (typeof balanceTokens !== 'number' || !Number.isFinite(balanceTokens)) {
      return 'balanceTokens must be a number.';
    }
    if (balanceTokens < MIN_BALANCE || balanceTokens > MAX_BALANCE) {
      return `balanceTokens must be between ${MIN_BALANCE} and ${MAX_BALANCE}; got ${balanceTokens}.`;
    }
  }
  if (topUpTokens !== undefined && (typeof topUpTokens !== 'number' || !Number.isFinite(topUpTokens) || topUpTokens <= 0)) {
    return 'topUpTokens must be a number above 0.';
  }
  if (resetUsage !== undefined && typeof resetUsage !== 'boolean') {
    return 'resetUsage must be true or false.';
  }
  return null;
}

export function registerLocalStoreRoutes(app: Express, deps: LocalStoreDeps): void {
  const quotaFile = deps.prepaidQuotaFile ?? PREPAID_QUOTA_FILE;
  // Workspace persistence routes
  app.get('/api/workspace', (_req, res) => {
    try {
      const workspace = readWorkspaceDisk();
      res.json({
        ok: true,
        exists: workspace !== null,
        workspace,
        storage: 'local-file',
      });
    } catch (err) {
      console.error('Failed to read local workspace file:', err);
      res.status(500).json({
        ok: false,
        error: 'Failed to read local workspace file.',
      });
    }
  });

  app.put('/api/workspace', (req, res) => {
    try {
      const normalized = normalizeWorkspacePayload(req.body);
      if (!normalized) {
        res.status(400).json({
          ok: false,
          error: 'Invalid workspace payload. Expected projects and conversations arrays.',
        });
        return;
      }

      normalized.updatedAt = new Date().toISOString();
      const byteLength = Buffer.byteLength(JSON.stringify(normalized), 'utf8');
      if (byteLength > MAX_WORKSPACE_BYTES) {
        res.status(413).json({
          ok: false,
          error: 'Workspace payload exceeds the 8 MB local storage safety limit.',
        });
        return;
      }

      writeJsonAtomic(WORKSPACE_STORE_FILE, normalized);
      res.json({
        ok: true,
        updatedAt: normalized.updatedAt,
        bytes: byteLength,
        storage: 'local-file',
      });
    } catch (err) {
      console.error('Failed to save local workspace file:', err);
      res.status(500).json({
        ok: false,
        error: 'Failed to save local workspace file.',
      });
    }
  });

  // Prepaid quota routes
  async function buildPrepaidQuotaResponse() {
    const state = loadPrepaidQuotaDisk(quotaFile);
    let coreRunlogTokens = 0;
    let creditsRemaining: number | null = null;
    // Run-log tokens that could not be read counted as 0 without a word, and the meter dropped.
    let runlogError: string | null = null;

    if (deps.hasRatCore) {
      const script = [
        'import json, sys',
        'from datetime import datetime',
        'from rat.config import load_config',
        'from rat.runlog import read_entries',
        'from rat.store import WorkspaceStore',
        'payload = json.loads(sys.stdin.read() or "{}")',
        'def _ts(s):',
        '    try:',
        '        return datetime.fromisoformat(str(s).replace("Z", "+00:00"))',
        '    except ValueError:',
        '        return None',
        // After "Reset usage", count only the calls logged since then.
        'since = _ts(payload["since"]) if payload.get("since") else None',
        'def _counts(e):',
        '    if since is None:',
        '        return True',
        '    t = _ts(e.timestamp) if e.timestamp else None',
        '    return t is not None and t.tzinfo is not None and t >= since',
        'cfg = load_config()',
        'entries = read_entries(cfg.runlog_file)',
        'tokens = sum(int(e.tokens or 0) for e in entries if e.tokens and _counts(e))',
        'credits = WorkspaceStore(cfg).read_credits()',
        'print(json.dumps({"runlog_tokens": tokens, "credits": credits}))',
      ].join('\n');
      const coreRes = await deps.runRatCorePython(script, { since: state.usageResetAt ?? null }, 3500);
      if (coreRes.ok && coreRes.data && typeof coreRes.data === 'object') {
        const d = coreRes.data as { runlog_tokens?: unknown; credits?: unknown };
        if (typeof d.runlog_tokens === 'number' && Number.isFinite(d.runlog_tokens) && d.runlog_tokens > 0) {
          coreRunlogTokens = Math.round(d.runlog_tokens);
        }
        if (typeof d.credits === 'number' && Number.isFinite(d.credits)) {
          creditsRemaining = Math.round(d.credits);
        }
      } else if (!coreRes.ok) {
        runlogError = `rat run-log usage is not included: ${coreRes.reason}`;
      }
    }

    const totalUsed = state.usedTokens + coreRunlogTokens;
    const remainingTokens = Math.max(0, state.balanceTokens - totalUsed);
    const usagePct = Math.min(
      100,
      Number(((totalUsed / Math.max(1, state.balanceTokens)) * 100).toFixed(1))
    );
    const level: 'healthy' | 'warning' | 'critical' =
      usagePct >= 88 ? 'critical' : usagePct >= 65 ? 'warning' : 'healthy';

    return {
      ok: true,
      usedTokens: totalUsed,
      balanceTokens: state.balanceTokens,
      remainingTokens,
      usagePct,
      level,
      creditsRemaining,
      model: MODEL,
      hasGeminiKey: Boolean(getGeminiApiKey()),
      breakdown: {
        chat: state.breakdown.chat,
        agent: state.breakdown.agent + coreRunlogTokens,
        qa: state.breakdown.qa,
        translate: state.breakdown.translate,
      },
      recentEvents: state.recentEvents.slice(-6).reverse(),
      cycleStartedAt: state.cycleStartedAt,
      updatedAt: state.updatedAt,
      ...(runlogError ? { runlogError } : {}),
    };
  }

  app.get('/api/quota/prepaid', async (_req, res) => {
    try {
      res.json(await buildPrepaidQuotaResponse());
    } catch (err) {
      console.error('Failed to load prepaid quota:', err);
      res.status(500).json({
        ok: false,
        error: 'Failed to load prepaid quota.',
      });
    }
  });

  app.post('/api/quota/prepaid', async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        balanceTokens?: unknown;
        topUpTokens?: unknown;
        resetUsage?: unknown;
      };
      // A wrong type or an out-of-range number used to be dropped or clamped silently, with a 200.
      const problem = prepaidUpdateProblem(body);
      if (problem) {
        res.status(400).json({ ok: false, error: problem });
        return;
      }
      const state = loadPrepaidQuotaDisk(quotaFile);
      const nowIso = new Date().toISOString();

      if (body.resetUsage === true) {
        state.usageResetAt = nowIso;
        state.usedTokens = 0;
        state.breakdown = { chat: 0, agent: 0, qa: 0, translate: 0 };
        state.recentEvents = [];
        state.cycleStartedAt = nowIso;
      }

      if (typeof body.balanceTokens === 'number' && Number.isFinite(body.balanceTokens)) {
        state.balanceTokens = Math.round(body.balanceTokens);
      }

      if (typeof body.topUpTokens === 'number' && Number.isFinite(body.topUpTokens) && body.topUpTokens > 0) {
        const after = state.balanceTokens + Math.round(body.topUpTokens);
        // Cutting it to the ceiling answered 200 as if the whole top-up had been added.
        if (after > MAX_BALANCE) {
          res.status(400).json({
            ok: false,
            error: `A top-up of ${Math.round(body.topUpTokens)} would take the balance to ${after}; the most is ${MAX_BALANCE}, so up to ${Math.max(0, MAX_BALANCE - state.balanceTokens)} can be added.`,
          });
          return;
        }
        state.balanceTokens = after;
      }

      state.updatedAt = nowIso;
      // The background meter tolerates a failed write; a change the user asked for must not look accepted.
      try {
        writeJsonAtomic(quotaFile, state);
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: `Prepaid quota change was not saved to ${quotaFile}: ${err instanceof Error ? err.message : String(err)}`,
        });
        return;
      }
      res.json(await buildPrepaidQuotaResponse());
    } catch (err) {
      console.error('Failed to update prepaid quota:', err);
      res.status(500).json({
        ok: false,
        error: 'Failed to update prepaid quota.',
      });
    }
  });
}
