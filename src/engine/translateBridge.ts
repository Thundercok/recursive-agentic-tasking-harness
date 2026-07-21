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

/**
 * Source text after the direction swap: the translation becomes the source, and a second swap brings the original
 * back. It always put the translation in, so swapping twice left Vietnamese text under English → Vietnamese.
 */
export function swapTranslationSource(currentSource: string, record: TranslationRecord | null): string {
  if (!record?.translatedText) return currentSource;
  const cur = currentSource.trim();
  if (cur === record.sourceText.trim()) return record.translatedText;
  if (cur === record.translatedText.trim()) return record.sourceText;
  return currentSource;
}

/** Note title for a saved translation: the direction and the start of the text, so saved ones can be told apart. */
export function translationNoteTitle(record: Pick<TranslationRecord, 'direction' | 'sourceText'>): string {
  const dir = record.direction === 'en-vi' ? 'EN → VI' : 'VI → EN';
  const words = Array.from(record.sourceText.replace(/\s+/g, ' ').trim());
  const snippet = words.length > 48 ? `${words.slice(0, 48).join('').trimEnd()}…` : words.join('');
  return snippet ? `${dir}: ${snippet}` : `Translation (${dir})`;
}

/** What /api/translate takes in one request (server/aiRoutes.ts MAX_TRANSLATE_CHARS). */
export const MAX_TRANSLATE_CHARS = 12_000;

/** Page text for "Translate page": the whole page up to what the server takes (it was cut at 2000 without a word). */
export function pageTextForTranslation(text: string): { text: string; cut: boolean } {
  if (text.length <= MAX_TRANSLATE_CHARS) return { text, cut: false };
  const head = text.slice(0, MAX_TRANSLATE_CHARS);
  const space = head.lastIndexOf(' ');
  return { text: space > MAX_TRANSLATE_CHARS / 2 ? head.slice(0, space) : head, cut: true };
}
