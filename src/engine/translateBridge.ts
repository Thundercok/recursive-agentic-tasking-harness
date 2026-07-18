import { readJsonBody } from './httpJson';
import type {
  TranslationGlossaryItem,
  TranslationRecord,
  TranslationSource,
} from '../types';

export interface TranslateRequestInput {
  text: string;
  direction: 'en-vi' | 'vi-en';
  docName?: string;
  page?: number;
}

interface TranslateApiResponse {
  direction?: 'en-vi' | 'vi-en';
  translatedText?: string;
  glossary?: TranslationGlossaryItem[];
  source?: string;
  engine?: string;
  error?: string;
}

export function normalizeTranslationSource(raw?: string): TranslationSource {
  return raw === 'local' || raw === 'opus-mt' || raw === 'argos' ? 'local' : 'gemini';
}

export function formatTranslationSourceLabel(source?: TranslationSource): string {
  return source === 'local' ? 'local model' : 'gemini';
}

export async function requestTranslation(
  input: TranslateRequestInput,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<TranslationRecord> {
  const resp = await fetchImpl('/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: input.text,
      direction: input.direction,
    }),
  });

  const data = (await readJsonBody<TranslateApiResponse>(resp)) ?? {};
  if (!resp.ok) {
    throw new Error(data.error || `Lỗi dịch thuật (${resp.status})`);
  }
  if (typeof data.translatedText !== 'string' || !data.translatedText.trim()) {
    throw new Error('The translation came back empty. Try again, or switch the translation engine.');
  }

  const source = normalizeTranslationSource(data.source ?? data.engine);
  return {
    id: `tr-${Date.now()}`,
    direction: data.direction === 'vi-en' || data.direction === 'en-vi' ? data.direction : input.direction,
    sourceText: input.text,
    translatedText: data.translatedText || '',
    glossary: Array.isArray(data.glossary) ? data.glossary : [],
    source,
    engine: typeof data.engine === 'string' ? data.engine : source,
    sourceDocName: input.docName,
    sourcePage: input.page,
    createdAt: new Date().toISOString().slice(0, 10),
  };
}
