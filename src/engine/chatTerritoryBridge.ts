/**
 * Pure bridge helpers connecting ChatOrbitView planets to HexMap territories and files.
 * - Maps a chat's touched file paths onto the project's RepoGraph parts (territories).
 * - Computes clickable mini-hex moon items for the hovered/selected chat planet.
 */
import type { RepoGraphPayload } from './hexMap';
import type { WorkNode } from './workGraph';

export interface ChatFileMoon {
  id: string;
  label: string;
  /** Full file path when pointing to a specific file, or null for a whole part. */
  filePath: string | null;
  /** Containing territory part id (e.g. `rat`, `tests`, `docs`). */
  partId: string | null;
  /** Heat 0..1 using HexMap's warmth palette. */
  warmth: number;
  /** Optional line diff summary. */
  added?: number;
  removed?: number;
}

export function warmthFromTimestamp(atSec: number, nowSec = Date.now() / 1000): number {
  if (!atSec) return 0.25;
  const h = (nowSec - atSec) / 3600;
  return h < 3 ? 1 : h < 24 ? 0.62 : h < 72 ? 0.36 : 0.2;
}

/**
 * Resolves which RepoGraph part ids (e.g. `"rat"`, `"tests"`) a chat touches based on its `files`.
 * Returns deduplicated part ids ordered by touch frequency then path order.
 */
export function resolveChatTerritoryIds(
  chat: WorkNode,
  graph: RepoGraphPayload | null
): string[] {
  const parts = graph?.parts ?? [];
  if (parts.length === 0 || (chat.files ?? []).length === 0) return [];

  const fileToPart = new Map<string, string>();
  const partIds = new Set<string>();
  for (const p of parts) {
    if (p.id) partIds.add(p.id);
    for (const [filePath] of p.files) {
      if (p.id) fileToPart.set(filePath, p.id);
    }
  }

  const votes = new Map<string, number>();
  for (const f of chat.files) {
    const clean = f.path.replace(/^\.?\//, '');
    let hit = fileToPart.get(clean);
    if (!hit) {
      for (let slash = clean.lastIndexOf('/'); slash > 0; slash = clean.lastIndexOf('/', slash - 1)) {
        const prefix = clean.slice(0, slash);
        if (partIds.has(prefix)) {
          hit = prefix;
          break;
        }
      }
    }
    if (!hit) {
      const top = clean.includes('/') ? clean.slice(0, clean.indexOf('/')) : '';
      if (top && partIds.has(top)) hit = top;
    }
    if (hit) {
      votes.set(hit, (votes.get(hit) ?? 0) + 1);
    }
  }

  return [...votes.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id]) => id);
}

/**
 * Builds the clickable mini-hex moons fanned around the hovered/selected chat planet.
 * Prefers distinct touched files (mapping each to its HexMap territory + file warmth);
 * caps at `maxMoons` to keep the orbital ring readable.
 */
export function buildChatFileMoons(
  chat: WorkNode,
  graph: RepoGraphPayload | null,
  maxMoons = 6,
  nowSec = Date.now() / 1000
): ChatFileMoon[] {
  const files = chat.files ?? [];
  if (files.length === 0) return [];

  const parts = graph?.parts ?? [];
  const fileMeta = new Map<string, { partId: string | null; at: number }>();
  const partIds = new Set<string>();
  const partAt = new Map<string, number>();

  for (const p of parts) {
    if (p.id) {
      partIds.add(p.id);
      partAt.set(p.id, p.last.at);
    }
    for (const [filePath, at] of p.files) {
      fileMeta.set(filePath, { partId: p.id || null, at });
    }
  }

  const findPart = (cleanPath: string): string | null => {
    const exact = fileMeta.get(cleanPath);
    if (exact?.partId) return exact.partId;
    for (let slash = cleanPath.lastIndexOf('/'); slash > 0; slash = cleanPath.lastIndexOf('/', slash - 1)) {
      const prefix = cleanPath.slice(0, slash);
      if (partIds.has(prefix)) return prefix;
    }
    const top = cleanPath.includes('/') ? cleanPath.slice(0, cleanPath.indexOf('/')) : '';
    return top && partIds.has(top) ? top : null;
  };

  const out: ChatFileMoon[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    const clean = f.path.replace(/^\.?\//, '');
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    const meta = fileMeta.get(clean);
    const partId = findPart(clean);
    const at = meta?.at ?? (partId ? partAt.get(partId) ?? 0 : Math.round(nowSec - chat.updatedMinutesAgo * 60));
    const slash = clean.lastIndexOf('/');
    const base = slash >= 0 ? clean.slice(slash + 1) : clean;
    out.push({
      id: `moon-file:${clean}`,
      label: base,
      filePath: clean,
      partId,
      warmth: warmthFromTimestamp(at, nowSec),
      added: f.added,
      removed: f.removed,
    });
    if (out.length >= maxMoons) break;
  }
  return out;
}
