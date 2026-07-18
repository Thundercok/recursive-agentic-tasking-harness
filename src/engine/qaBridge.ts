import { readJsonBody } from './httpJson';
import type { AnswerBullet, QaSource } from '../types';

export interface AskPassageInput {
  docId: string;
  docName: string;
  pageNumber: number;
  heading?: string;
  text: string;
}

export interface AskRequestInput {
  query: string;
  passages: AskPassageInput[];
}

export interface AskAnswerResult {
  found: boolean;
  title?: string;
  bullets: AnswerBullet[];
  primarySourceIndex: number;
  sectionLabel?: string;
  source: QaSource;
  engine: string;
  model?: string;
}

interface AskApiResponse {
  found?: boolean;
  title?: string;
  bullets?: AnswerBullet[];
  primarySourceIndex?: number;
  sectionLabel?: string;
  source?: string;
  engine?: string;
  model?: string;
  error?: string;
}

export function normalizeQaSource(raw?: string): QaSource {
  if (!raw) return 'gemini';
  const normalized = raw.trim().toLowerCase();
  return normalized === 'local' ||
    normalized === 'local-slm' ||
    normalized === 'ollama' ||
    normalized === 'mlx' ||
    normalized === 'rat-local'
    ? 'local'
    : 'gemini';
}

export function formatQaSourceLabel(source?: QaSource): string {
  return source === 'local' ? 'local model' : 'gemini';
}

export async function requestDocumentAnswer(
  input: AskRequestInput,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<AskAnswerResult> {
  const resp = await fetchImpl('/api/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: input.query,
      passages: input.passages,
    }),
  });

  const data = (await readJsonBody<AskApiResponse>(resp)) ?? {};
  if (!resp.ok) {
    throw new Error(data.error || `Lỗi máy chủ (${resp.status})`);
  }

  const source = normalizeQaSource(data.source ?? data.engine);
  const bullets = Array.isArray(data.bullets) ? data.bullets : [];
  const primarySourceIndex =
    typeof data.primarySourceIndex === 'number' &&
    data.primarySourceIndex >= 0 &&
    data.primarySourceIndex < input.passages.length
      ? data.primarySourceIndex
      : 0;

  return {
    found: data.found !== false,
    title: typeof data.title === 'string' ? data.title : undefined,
    bullets,
    primarySourceIndex,
    sectionLabel: typeof data.sectionLabel === 'string' ? data.sectionLabel : undefined,
    source,
    engine: typeof data.engine === 'string' ? data.engine : source,
    model: typeof data.model === 'string' ? data.model : undefined,
  };
}
