import type { SmartNote } from '../types';
import { foldVietnamese } from './hybridSearch';

export type NoteSortOption = 'updatedAt' | 'createdAt';

function parseDateValue(value: string | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

function parseTimestampFromId(id: string): number | null {
  const match = id.match(/(\d{12,14})/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

export function getNoteCreatedTimestamp(note: SmartNote): number {
  return (
    parseDateValue(note.createdAt) ??
    parseTimestampFromId(note.id) ??
    parseDateValue(note.updatedAt) ??
    0
  );
}

export function getNoteUpdatedTimestamp(note: SmartNote): number {
  return (
    parseDateValue(note.updatedAt) ??
    parseDateValue(note.createdAt) ??
    parseTimestampFromId(note.id) ??
    0
  );
}

/** YYYY-MM-DD in the user's own time zone (toISOString gives the UTC day, which is "yesterday" after midnight in Asia). */
export function localDateStamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatNoteDateLabel(value: string | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    const t = Date.parse(trimmed);
    if (Number.isFinite(t)) return localDateStamp(new Date(t));
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  return trimmed;
}

export function sortNotes(notes: SmartNote[], sortBy: NoteSortOption): SmartNote[] {
  return [...notes].sort((a, b) => {
    const primaryA =
      sortBy === 'createdAt' ? getNoteCreatedTimestamp(a) : getNoteUpdatedTimestamp(a);
    const primaryB =
      sortBy === 'createdAt' ? getNoteCreatedTimestamp(b) : getNoteUpdatedTimestamp(b);
    if (primaryB !== primaryA) {
      return primaryB - primaryA;
    }
    const secondaryA =
      sortBy === 'createdAt' ? getNoteUpdatedTimestamp(a) : getNoteCreatedTimestamp(a);
    const secondaryB =
      sortBy === 'createdAt' ? getNoteUpdatedTimestamp(b) : getNoteCreatedTimestamp(b);
    if (secondaryB !== secondaryA) {
      return secondaryB - secondaryA;
    }
    return a.title.localeCompare(b.title);
  });
}

/** Accent-free and NFD-safe: "ke hoach" finds "Kế hoạch", like the command palette. */
export function noteMatchesQuery(note: SmartNote, query: string): boolean {
  const q = foldVietnamese(query.trim());
  if (!q) return true;
  // Tags are shown under each title in the list, so they are searched too.
  const tags = Array.isArray(note.tags) ? note.tags.join(' ') : '';
  return [note.title, note.content, note.sourceDocName ?? '', tags].some((field) => foldVietnamese(field).includes(q));
}

/** A download name that keeps Vietnamese (and other) letters; only separators and symbols become dashes. */
export function noteExportFileName(title: string): string {
  const slug = title
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
  return `${slug || 'note'}.md`;
}

/** Why a new note cannot be saved yet, or null when it can (the Save button used to do nothing silently). */
export function newNoteProblem(title: string, content: string): string | null {
  if (!title.trim() && !content.trim()) return 'Add a title and some content to save this note.';
  if (!title.trim()) return 'Add a title to save this note.';
  if (!content.trim()) return 'Add some content to save this note.';
  return null;
}

/**
 * Title for a reply saved to Notes: its first line of text, without Markdown marks. A reply that opened with a
 * code block was saved as a note titled "```python".
 */
export function deriveNoteTitle(text: string, fallback = 'Workspace note'): string {
  // Prefer the first line of prose outside code blocks; a reply that is only code takes its first code line.
  let inFence = false;
  let prose: string | undefined;
  let code: string | undefined;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (/^(`{3,}|~{3,})/.test(l)) {
      inFence = !inFence;
      continue;
    }
    if (!l) continue;
    if (inFence) code ??= l;
    else {
      prose = l;
      break;
    }
  }
  const line = prose ?? code;
  if (!line) return fallback;
  const cleaned = line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/\*\*|__|`/g, '')
    .trim();
  if (!cleaned) return fallback;
  const chars = Array.from(cleaned);
  return chars.length > 60 ? chars.slice(0, 60).join('') : cleaned;
}
