import type { ActiveRoute, RoutedIntent } from '../types';
import { foldVietnamese } from './hybridSearch';
import { resolveExtension } from './extensions';
import type { ExtensionContext } from './extensions';
import './harnessExtension';
import './libraryExtension';

const VIETNAMESE_DIACRITIC_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

export function detectLanguageDirection(text: string): 'en-vi' | 'vi-en' {
  const trimmed = text.trim();
  if (VIETNAMESE_DIACRITIC_RE.test(trimmed)) {
    return 'vi-en';
  }
  return 'en-vi';
}

/**
 * Single straightforward intent router mapping prefixes/commands
 * ("dịch", "ghi chú", "agent:", "/handoff", "/rat tools", etc.) or plain chat text
 * into a unified ActiveRoute state.
 */
export function routeInput(rawInput: string, ctx?: Partial<ExtensionContext>): ActiveRoute {
  const trimmed = rawInput.trim();
  const folded = foldVietnamese(trimmed);

  // 1. Slash commands (/rat ..., /status, /handoff, /vitals, /history, /evolve, /race, /debug)
  if (
    /^\/rat(\s|$)/i.test(trimmed) ||
    /^\/(status|search|dedup|tools|help|debug|handoff|vitals|history|evolve|race)(\s|$)/i.test(trimmed)
  ) {
    const command = trimmed.startsWith('/rat') ? trimmed : `/rat ${trimmed.slice(1)}`;
    const isCoreSubView = /^\/rat\s+(handoff|vitals|history|evolve|race)(\s|$)/i.test(command);
    return {
      kind: 'tools',
      tab: isCoreSubView ? 'extension' : 'desk',
      toolTag: isCoreSubView ? 'rat_core' : 'kernel_cli',
      label: `lệnh ${command}`,
      rawInput: trimmed,
      payload: command,
    };
  }

  // 2. Translation ("dịch", "dịch: ...", "translate ...")
  if (/^(?:mở\s+)?(?:dịch(?:\s+thuật)?|dich(?:\s+thuat)?|bàn\s+dịch|translate)$/i.test(trimmed)) {
    return {
      kind: 'translate',
      tab: 'translate',
      toolTag: 'translate_card',
      label: 'mở bàn dịch thuật',
      rawInput: trimmed,
      payload: '',
      direction: 'en-vi',
    };
  }
  const translatePrefix = trimmed.match(
    /^(?:dịch|dich|translate)(?:\s+(?:sang\s+(?:tiếng\s+)?(?:việt|viet|anh|english|vi|en)|to\s+(?:vietnamese|english|vi|en)))?\s*[:\-]?\s+([\s\S]+)$/i
  );
  if (translatePrefix) {
    const payload = translatePrefix[1].trim();
    let direction = detectLanguageDirection(payload);
    if (/sang\s+(?:tiếng\s+)?(?:anh|english|en)|to\s+(?:english|en)/i.test(trimmed)) {
      direction = 'vi-en';
    } else if (/sang\s+(?:tiếng\s+)?(?:việt|viet|vi)|to\s+(?:vietnamese|vi)/i.test(trimmed)) {
      direction = 'en-vi';
    }
    return {
      kind: 'translate',
      tab: 'translate',
      toolTag: 'translate_card',
      label: `dịch ${direction === 'en-vi' ? 'Anh → Việt' : 'Việt → Anh'}`,
      rawInput: trimmed,
      payload,
      direction,
    };
  }

  // 3. Smart Notes ("ghi chú", "ghi chú: ...", "sổ tay", "note: ...")
  if (/^(?:mở\s+)?(?:ghi\s+chú|ghi\s+chu|sổ\s+tay|so\s+tay|notes?)$/i.test(trimmed)) {
    return {
      kind: 'notes',
      tab: 'notes',
      toolTag: 'smart_notes',
      label: 'mở sổ tay',
      rawInput: trimmed,
      payload: '',
    };
  }
  const noteCreate = trimmed.match(
    /^(?:ghi\s+chú|ghi\s+chu|lưu\s+ghi\s+chú|luu\s+ghi\s+chú|lưu\s+note|note)\s*[:\-]?\s+([\s\S]+)$/i
  );
  if (noteCreate) {
    return {
      kind: 'notes',
      tab: 'notes',
      toolTag: 'smart_notes',
      label: 'lưu ngay vào sổ tay',
      rawInput: trimmed,
      payload: noteCreate[1].trim(),
    };
  }

  // 4. Dynamic Extensions Registry (e.g. quiz, external agent harness, document library)
  const resolvedExtension = resolveExtension(trimmed, ctx);
  if (resolvedExtension) {
    return {
      kind: 'extension',
      extensionId: resolvedExtension.extension.id,
      tab: 'extension',
      toolTag: resolvedExtension.extension.toolTag,
      label: resolvedExtension.label,
      rawInput: trimmed,
      payload: resolvedExtension.payload,
    };
  }

  // 6. Explicit file/passage search prefix or ROADMAP 0.1 search phrases
  const searchPrefix = trimmed.match(/^(?:tìm|tim|find|search|mở\s+tệp|mo\s+tep)\s*[:\-]?\s+([\s\S]+)$/i);
  if (searchPrefix) {
    return {
      kind: 'search',
      tab: 'desk',
      toolTag: 'hybrid_search',
      label: 'tìm trong tệp',
      rawInput: trimmed,
      payload: searchPrefix[1].trim(),
    };
  }

  // 7. Pasted long English paragraph (>= 18 words, no question mark) -> translate
  const words = trimmed.split(/\s+/);
  if (words.length >= 18 && !VIETNAMESE_DIACRITIC_RE.test(trimmed) && !trimmed.endsWith('?')) {
    return {
      kind: 'translate',
      tab: 'translate',
      toolTag: 'translate_card',
      label: 'dịch Anh → Việt',
      rawInput: trimmed,
      payload: trimmed,
      direction: 'en-vi',
    };
  }

  // 8. ROADMAP 0.1 false-positive guards for search noun phrases
  if (
    /^ai\s+(?:ethics|model|report|paper|agent|slides|notes|project)\b/i.test(folded) ||
    /^sao\s+chep\b/i.test(folded) ||
    /^do\s+an\b/i.test(folded)
  ) {
    return {
      kind: 'search',
      tab: 'desk',
      toolTag: 'hybrid_search',
      label: 'tìm trong tệp',
      rawInput: trimmed,
      payload: trimmed,
    };
  }

  // 9. Plain chat text (default)
  return {
    kind: 'chat',
    tab: 'desk',
    toolTag: 'chat_agent',
    label: 'trò chuyện cùng Chuột',
    rawInput: trimmed,
    payload: trimmed,
  };
}

/**
 * Compatibility adapter preserving the legacy RoutedIntent union.
 */
export function routeComposerIntent(rawInput: string): RoutedIntent {
  const route = routeInput(rawInput);
  switch (route.kind) {
    case 'tools':
      return { type: 'command', command: route.payload };
    case 'translate':
      return { type: 'translate', text: route.payload, direction: route.direction ?? 'en-vi' };
    case 'notes':
      return {
        type: 'note',
        action: route.payload ? 'create' : 'open',
        content: route.payload,
      };
    case 'extension':
      if (route.extensionId === 'library') {
        return { type: 'library' };
      }
      return {
        type: 'extension',
        extensionId: route.extensionId ?? 'unknown',
        payload: route.payload,
      };
    case 'library':
      return { type: 'library' };
    case 'search':
      return { type: 'search', query: route.payload };
    case 'chat':
      return { type: 'ask', query: route.payload };
  }
}
