import type {
  PrepaidQuotaSnapshot,
  RatCoreDietSavings,
  RatCoreModelOption,
  RatCoreTrimResponse,
  RatCoreUndoResponse,
} from './ratCoreTypes';
import { normalizePrepaidQuota, normalizeRatCoreDietSavings } from './ratCoreNormalizers';

export * from './ratCoreTypes';
export * from './ratCoreNormalizers';

/** `taskId` names the run whose diff to undo; without it the server takes the newest run whose diff starts with `patch`. */
export async function requestUndoPatch(
  patch: string,
  apply: boolean,
  taskId?: string
): Promise<RatCoreUndoResponse> {
  try {
    const resp = await fetch('/api/rat-core/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch, apply, ...(taskId ? { taskId } : {}) }),
    });
    const data = (await resp.json().catch(() => null)) as Partial<RatCoreUndoResponse> | null;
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

export async function fetchDietStatus(): Promise<RatCoreDietSavings | null> {
  try {
    const resp = await fetch('/api/diet/status');
    if (!resp.ok) return null;
    return normalizeRatCoreDietSavings(await resp.json());
  } catch {
    return null;
  }
}

export async function updateDietSettings(payload: {
  dietPaused?: boolean;
  resetStats?: boolean;
}): Promise<RatCoreDietSavings | null> {
  try {
    const resp = await fetch('/api/diet/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) return null;
    return normalizeRatCoreDietSavings(await resp.json());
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
