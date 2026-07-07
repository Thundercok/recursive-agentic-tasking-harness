import type { SmartNote } from '../types';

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

export function formatNoteDateLabel(value: string | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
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
