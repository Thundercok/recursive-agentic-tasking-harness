/** Whether RAT's server can be reached. */

export interface Reach {
  reachable: boolean;
  misses: number;
}

export const REACHED: Reach = { reachable: true, misses: 0 };

/** One missed answer may be a restart or a network change; two in a row are an outage. */
export function nextReach(prev: Reach, answered: boolean): Reach {
  if (answered) return prev.reachable && prev.misses === 0 ? prev : REACHED;
  const misses = prev.misses + 1;
  return { reachable: prev.reachable && misses < 2, misses };
}

/** Milliseconds until the server is asked again. */
export function nextAskIn(reach: Reach): number {
  if (!reach.reachable) return 3000;
  return reach.misses > 0 ? 1000 : 8000;
}

type Get = (url: string, init: RequestInit) => Promise<Pick<Response, 'status'>>;

/** Any answer of the server itself counts, also a refusal; a proxy that says the server is gone does not. */
export async function serverAnswers(get: Get, timeoutMs = 8000): Promise<boolean> {
  try {
    const { status } = await get('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    return ![502, 503, 504].includes(status);
  } catch {
    return false;
  }
}
