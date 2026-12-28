import type { CapabilityGraphPayload } from './capabilityGraph';
import type { BoardProjectPayload } from './workGraph';

/**
 * Remembers the last live graph so the canvas opens at once and refreshes behind the scenes.
 * Every live request starts Python, so without this the first real graph takes seconds.
 */
export interface GraphSnapshot<Line = unknown> {
  savedAt: number;
  line: Line | null;
  boards: BoardProjectPayload[];
  capability: Record<string, CapabilityGraphPayload>;
  activeRepoId: string | null;
}

export type SnapshotStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const SNAPSHOT_KEY = 'rat-work-graph-snapshot-v1';
/** Older than this, a remembered graph misleads more than it helps. */
export const SNAPSHOT_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
/** Browsers allow about 5M characters per site; the workspace itself needs most of that. */
export const SNAPSHOT_MAX_CHARS = 1_500_000;

function browserStorage(): SnapshotStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // storage can be blocked by the browser
  }
}

export function readGraphSnapshot<Line>(
  storage: SnapshotStorage | null = browserStorage(),
  now: number = Date.now()
): GraphSnapshot<Line> | null {
  try {
    const raw = storage?.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<GraphSnapshot<Line>> | null;
    if (!data || typeof data.savedAt !== 'number') return null;
    const age = now - data.savedAt;
    if (age < 0 || age > SNAPSHOT_MAX_AGE_MS) return null;
    return {
      savedAt: data.savedAt,
      line: data.line ?? null,
      boards: Array.isArray(data.boards) ? data.boards : [],
      capability:
        data.capability && typeof data.capability === 'object' && !Array.isArray(data.capability)
          ? data.capability
          : {},
      activeRepoId: typeof data.activeRepoId === 'string' ? data.activeRepoId : null,
    };
  } catch {
    return null;
  }
}

/** Merges into the saved snapshot. Losing it only costs a slower next start, so failures are silent. */
export function patchGraphSnapshot(
  patch: Partial<Omit<GraphSnapshot, 'savedAt'>>,
  storage: SnapshotStorage | null = browserStorage(),
  now: number = Date.now()
): void {
  if (!storage) return;
  try {
    const prev = readGraphSnapshot(storage, now);
    const next: GraphSnapshot = {
      line: null,
      boards: [],
      activeRepoId: null,
      ...prev,
      ...patch,
      capability: { ...prev?.capability, ...patch.capability },
      savedAt: now,
    };
    const text = JSON.stringify(next);
    if (text.length > SNAPSHOT_MAX_CHARS) storage.removeItem(SNAPSHOT_KEY);
    else storage.setItem(SNAPSHOT_KEY, text);
  } catch {
    // Full or blocked storage.
  }
}
