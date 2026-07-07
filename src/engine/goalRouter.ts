import type { RoutedIntent } from '../types';
import { foldVietnamese } from './hybridSearch';

const VIETNAMESE_DIACRITIC_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

export function detectLanguageDirection(text: string): 'en-vi' | 'vi-en' {
  const trimmed = text.trim();
  if (VIETNAMESE_DIACRITIC_RE.test(trimmed)) {
    return 'vi-en';
  }
  return 'en-vi';
}

/**
 * Routes a user's desk composer input to the right capability.
 * Mirrors RAT's `goal_routing.py` & ROADMAP 0.1 false-positive guards:
 * - "AI ethics report", "sao chép file", "do an tot nghiep" -> search (not question!)
 * - "ai là tác giả", "điều kiện ... là gì?" -> ask
 * - "/rat ..." -> slash command
 * - "dịch: ..." / "translate: ..." or long pasted English passage -> translate
 * - "quiz: ..." / "tạo trắc nghiệm ..." -> quiz
 */
export function routeComposerIntent(rawInput: string): RoutedIntent {
  const trimmed = rawInput.trim();
  const folded = foldVietnamese(trimmed);

  // 1. Slash commands (/rat ...)
  if (/^\/rat(\s|$)/i.test(trimmed) || /^\/(status|search|dedup|tools|help)(\s|$)/i.test(trimmed)) {
    const normalized = trimmed.startsWith('/rat') ? trimmed : `/rat ${trimmed.slice(1)}`;
    return { type: 'command', command: normalized };
  }

  // 2. Explicit translation prefix
  const translatePrefix = trimmed.match(/^(?:dịch|dich|translate)(?:\s+(?:sang\s+(?:tiếng\s+)?(?:việt|viet|anh|english|vi|en)|to\s+(?:vietnamese|english|vi|en)))?\s*[:\-]?\s+([\s\S]+)$/i);
  if (translatePrefix) {
    const payload = translatePrefix[1].trim();
    let direction = detectLanguageDirection(payload);
    if (/sang\s+(?:tiếng\s+)?(?:anh|english|en)|to\s+(?:english|en)/i.test(trimmed)) {
      direction = 'vi-en';
    } else if (/sang\s+(?:tiếng\s+)?(?:việt|viet|vi)|to\s+(?:vietnamese|vi)/i.test(trimmed)) {
      direction = 'en-vi';
    }
    return { type: 'translate', text: payload, direction };
  }

  // 3. Quiz intent
  if (/^(?:quiz|trắc nghiệm|trac nghiem|tạo\s+(?:\d+\s+)?câu\s+(?:hỏi\s+)?trắc nghiệm|tao\s+(?:\d+\s+)?cau\s+(?:hoi\s+)?trac nghiem|ôn tập|on tap)\b/i.test(trimmed)) {
    const topic = trimmed
      .replace(/^(?:quiz|trắc nghiệm|trac nghiem|tạo\s+(?:\d+\s+)?câu\s+(?:hỏi\s+)?trắc nghiệm|tao\s+(?:\d+\s+)?cau\s+(?:hoi\s+)?trac nghiem|ôn tập|on tap)\s*[:\-]?\s*/i, '')
      .trim();
    return { type: 'quiz', topic };
  }

  // 4. Explicit file/passage search prefix
  const searchPrefix = trimmed.match(/^(?:tìm|tim|find|search|mở\s+tệp|mo\s+tep)\s*[:\-]?\s+([\s\S]+)$/i);
  if (searchPrefix) {
    return { type: 'search', query: searchPrefix[1].trim() };
  }

  // 5. Pasted long English paragraph (>= 18 words, no question mark at end) -> auto-translate (ROADMAP 2.3)
  const words = trimmed.split(/\s+/);
  if (words.length >= 18 && !VIETNAMESE_DIACRITIC_RE.test(trimmed) && !trimmed.endsWith('?')) {
    return { type: 'translate', text: trimmed, direction: 'en-vi' };
  }

  // 6. ROADMAP 0.1 false-positive guards for search phrases starting with "ai", "sao", "do"
  if (
    /^ai\s+(?:ethics|model|report|paper|agent|slides|notes|project)\b/i.test(folded) ||
    /^sao\s+chep\b/i.test(folded) ||
    /^do\s+an\b/i.test(folded)
  ) {
    return { type: 'search', query: trimmed };
  }

  // 7. Question detection
  const isQuestion =
    trimmed.includes('?') ||
    /^(?:ai\s+la|tai\s+sao|vi\s+sao|khi\s+nao|o\s+dau|bao\s+nhieu|dieu\s+kien|so\s+sanh|giai\s+thich|tom\s+tat|phan\s+tich|cho\s+biet|hoi\s+|what|how|why|when|where|who|explain|summarize|compare|list)\b/i.test(folded) ||
    /\b(?:la\s+gi|nhu\s+the\s+nao|co\s+duoc\s+khong|bao\s+lau|bao\s+nhieu|o\s+trang\s+nao|khi\s+nao)\b/i.test(folded);

  if (isQuestion) {
    return { type: 'ask', query: trimmed };
  }

  // Short 1-4 word keyword queries default to instant hybrid search
  if (words.length <= 4) {
    return { type: 'search', query: trimmed };
  }

  return { type: 'ask', query: trimmed };
}
