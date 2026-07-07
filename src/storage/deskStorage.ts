import type { SmartNote, WorkspaceDocument } from '../types';

export const DESK_STORAGE_KEY = 'rat_desk_workspace_v1';
export const LEGACY_DOCS_KEY = 'rat_desk_custom_docs_v1';
export const LEGACY_NOTES_KEY = 'rat_desk_notes_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PersistedDeskData {
  documents: WorkspaceDocument[];
  notes: SmartNote[];
}

interface StoredEnvelope {
  version: 1;
  documents: WorkspaceDocument[];
  notes: SmartNote[];
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function isValidDocument(value: unknown): value is WorkspaceDocument {
  if (!value || typeof value !== 'object') return false;
  const doc = value as Partial<WorkspaceDocument>;
  return (
    typeof doc.id === 'string' &&
    doc.id.length > 0 &&
    typeof doc.name === 'string' &&
    doc.name.length > 0 &&
    Array.isArray(doc.pages) &&
    !doc.isSeeded
  );
}

function isValidNote(value: unknown): value is SmartNote {
  if (!value || typeof value !== 'object') return false;
  const note = value as Partial<SmartNote>;
  return (
    typeof note.id === 'string' &&
    note.id.length > 0 &&
    typeof note.title === 'string' &&
    typeof note.content === 'string'
  );
}

function sanitizeDocuments(raw: unknown): WorkspaceDocument[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const valid: WorkspaceDocument[] = [];
  for (const item of raw) {
    if (isValidDocument(item) && !seen.has(item.id)) {
      seen.add(item.id);
      valid.push(item);
    }
  }
  return valid;
}

function sanitizeNotes(raw: unknown): SmartNote[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const valid: SmartNote[] = [];
  for (const item of raw) {
    if (isValidNote(item) && !seen.has(item.id)) {
      seen.add(item.id);
      valid.push({
        ...item,
        tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string') : [],
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      });
    }
  }
  return valid;
}

export function loadDeskStorage(storage: StorageLike | null = getDefaultStorage()): PersistedDeskData {
  if (!storage) {
    return { documents: [], notes: [] };
  }

  try {
    const unifiedRaw = storage.getItem(DESK_STORAGE_KEY);
    if (unifiedRaw !== null) {
      const parsed = safeParseJson<Partial<StoredEnvelope>>(unifiedRaw);
      if (parsed && typeof parsed === 'object') {
        return {
          documents: sanitizeDocuments(parsed.documents),
          notes: sanitizeNotes(parsed.notes),
        };
      }
      return { documents: [], notes: [] };
    }

    // One-time safe migration from legacy split keys if present
    const legacyDocs = sanitizeDocuments(safeParseJson<unknown>(storage.getItem(LEGACY_DOCS_KEY)));
    const legacyNotes = sanitizeNotes(safeParseJson<unknown>(storage.getItem(LEGACY_NOTES_KEY)));
    const migrated: PersistedDeskData = { documents: legacyDocs, notes: legacyNotes };

    if (legacyDocs.length > 0 || legacyNotes.length > 0) {
      saveDeskStorage(migrated, storage);
    }
    return migrated;
  } catch {
    return { documents: [], notes: [] };
  }
}

export function saveDeskStorage(
  data: PersistedDeskData,
  storage: StorageLike | null = getDefaultStorage()
): boolean {
  if (!storage) return false;

  const envelope: StoredEnvelope = {
    version: 1,
    documents: sanitizeDocuments(data.documents),
    notes: sanitizeNotes(data.notes),
  };

  try {
    storage.setItem(DESK_STORAGE_KEY, JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

export function addDocumentsToLibrary(
  existing: WorkspaceDocument[],
  incoming: WorkspaceDocument[]
): WorkspaceDocument[] {
  if (incoming.length === 0) return existing;
  const incomingIds = new Set(incoming.map((d) => d.id));
  const filteredExisting = existing.filter((d) => !incomingIds.has(d.id));
  return [...incoming, ...filteredExisting];
}

export function removeDocumentFromLibrary(
  existing: WorkspaceDocument[],
  docId: string
): WorkspaceDocument[] {
  return existing.filter((d) => d.id !== docId);
}
