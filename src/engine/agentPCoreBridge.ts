import type {
  PrepaidQuotaSnapshot,
  AgentPCoreDietSavings,
  AgentPCoreModelOption,
  AgentPCoreTrimResponse,
  AgentPCoreUndoResponse,
} from './agentPCoreTypes';
import { normalizePrepaidQuota, normalizeAgentPCoreDietSavings } from './agentPCoreNormalizers';

export * from './agentPCoreTypes';
export * from './agentPCoreNormalizers';

export async function requestUndoPatch(
  patch: string,
  apply: boolean
): Promise<AgentPCoreUndoResponse> {
  try {
    const resp = await fetch('/api/agent-p-core/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch, apply }),
    });
    const data = (await resp.json().catch(() => null)) as Partial<AgentPCoreUndoResponse> | null;
    if (!data) {
      return { ok: false, applied: false, message: `HTTP ${resp.status}` };
    }
    return {
      ok: Boolean(data.ok),
      applied: Boolean(data.applied),
      message:
        typeof data.message === 'string' && data.message ? data.message : 'Undo request failed.',
    };
  } catch (err) {
    return {
      ok: false,
      applied: false,
      message: err instanceof Error ? err.message : 'Could not reach local undo bridge.',
    };
  }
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

export async function fetchDietStatus(): Promise<AgentPCoreDietSavings | null> {
  try {
    const resp = await fetch('/api/diet/status');
    if (!resp.ok) return null;
    return normalizeAgentPCoreDietSavings(await resp.json());
  } catch {
    return null;
  }
}

export async function updateDietSettings(payload: {
  dietPaused?: boolean;
  resetStats?: boolean;
}): Promise<AgentPCoreDietSavings | null> {
  try {
    const resp = await fetch('/api/diet/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) return null;
    return normalizeAgentPCoreDietSavings(await resp.json());
  } catch {
    return null;
  }
}

export async function requestAgentPCoreTrim(): Promise<AgentPCoreTrimResponse> {
  try {
    const resp = await fetch('/api/agent-p-core/trim', { method: 'POST' });
    const data = (await resp.json().catch(() => null)) as Partial<AgentPCoreTrimResponse> | null;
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
      reason: err instanceof Error ? err.message : 'Could not reach /api/agent-p-core/trim.',
    };
  }
}

export async function fetchAgentPCoreModels(agent: string): Promise<AgentPCoreModelOption[]> {
  try {
    const resp = await fetch(`/api/agent-p-core/models?agent=${encodeURIComponent(agent)}`);
    if (!resp.ok) return [];
    const data = (await resp.json()) as { ok?: boolean; models?: AgentPCoreModelOption[] };
    return Array.isArray(data.models) ? data.models : [];
  } catch {
    return [];
  }
}
