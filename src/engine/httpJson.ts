/**
 * Parse a response body as JSON, or null when it is not JSON (a proxy's HTML error page, an empty 502),
 * so callers report the HTTP status instead of "Unexpected token '<' ... is not valid JSON".
 */
export async function readJsonBody<T>(resp: Response): Promise<T | null> {
  try {
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}
