import { GoogleGenAI } from '@google/genai';

export function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.API_KEY || '').trim();
}

/** Which variable the Gemini key comes from; API_KEY is a name many other tools use too. */
export function geminiKeySource(): 'GEMINI_API_KEY' | 'API_KEY' | null {
  if ((process.env.GEMINI_API_KEY || '').trim()) return 'GEMINI_API_KEY';
  if (!process.env.GEMINI_API_KEY && (process.env.API_KEY || '').trim()) return 'API_KEY';
  return null;
}

export function getAiClient(): GoogleGenAI {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function errorStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { status?: unknown; code?: unknown };
  for (const v of [e.status, e.code]) {
    if (typeof v === 'number' && Number.isInteger(v)) return v;
  }
  return null;
}

// "429" / "403" only as a whole number: a 400 about "1429384 tokens" or a 404 for
// "request id 4031" is not a rate limit or a rejected key.
const RATE_LIMIT_RE = /(?<![\w.])429(?![\w.])|RESOURCE_EXHAUSTED/;
const FORBIDDEN_RE = /(?<![\w.])403(?![\w.])|PERMISSION_DENIED|API_KEY_INVALID/;

export function isRateLimitError(err: unknown): boolean {
  const status = errorStatus(err);
  if (status !== null) return status === 429;
  return RATE_LIMIT_RE.test(err instanceof Error ? err.message : String(err));
}

/** The API's own message from an ApiError whose message is the JSON error body. */
function apiMessage(msg: string): string {
  const start = msg.indexOf('{');
  if (start === -1) return msg;
  try {
    const body = JSON.parse(msg.slice(start)) as { error?: { message?: unknown; status?: unknown } };
    const m = body?.error?.message;
    if (typeof m === 'string' && m.trim()) {
      return typeof body.error?.status === 'string' ? `${m.trim()} (${body.error.status})` : m.trim();
    }
  } catch {
    // not a JSON body
  }
  return msg;
}

export function formatApiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('GEMINI_API_KEY is not configured')) {
    return { status: 503, message: 'GEMINI_API_KEY is not configured on the server.' };
  }
  const status = errorStatus(err);
  // A wrong key comes back as 400 INVALID_ARGUMENT with reason API_KEY_INVALID, not as 403.
  if (status === 403 || /API_KEY_INVALID|API key not valid/.test(msg) || (status === null && FORBIDDEN_RE.test(msg))) {
    const message =
      geminiKeySource() === 'API_KEY'
        ? 'Gemini API key was rejected. It came from API_KEY (no GEMINI_API_KEY is set), which may belong to another tool: set GEMINI_API_KEY in the server environment or .env.'
        : 'Gemini API key was rejected. Check GEMINI_API_KEY in the server environment or .env.';
    return { status: 403, message };
  }
  if (isRateLimitError(err)) {
    return { status: 429, message: 'Gemini API rate limit reached. Retry shortly.' };
  }
  return { status: 500, message: `Model request failed: ${apiMessage(msg)}` };
}
