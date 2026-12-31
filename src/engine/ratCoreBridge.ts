import type { RatCoreModelOption } from './ratCoreTypes';
import { apiFetch } from './apiToken';

export * from './ratCoreTypes';
export * from './ratCoreNormalizers';

export async function fetchRatCoreModels(agent: string): Promise<RatCoreModelOption[]> {
  try {
    const resp = await apiFetch(`/api/rat-core/models?agent=${encodeURIComponent(agent)}`);
    if (!resp.ok) return [];
    const data = (await resp.json()) as { ok?: boolean; models?: RatCoreModelOption[] };
    return Array.isArray(data.models) ? data.models : [];
  } catch {
    return [];
  }
}
