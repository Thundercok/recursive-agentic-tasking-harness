/**
 * Pure bridge helpers connecting ChatOrbitView planets to HexMap territories and files.
 * - Maps a chat's touched file paths onto the project's RepoGraph parts (territories).
 * - Builds compact mini-map polygon geometry mirroring HexMap's real root layout.
 * - Computes clickable mini-hex moon items for the hovered/selected chat planet.
 */
import {
  ROOT,
  around,
  buildHexTree,
  landOf,
  layLevel,
  type HexBox,
  type RepoGraphPayload,
} from './hexMap';
import type { WorkNode } from './workGraph';

export interface MiniMapTerritory {
  /** Part id (e.g. `rat`, `tests`) or `root` for root-level files. */
  partId: string;
  /** HexNode id (e.g. `part:rat`). */
  nodeId: string;
  label: string;
  about: string;
  fileCount: number;
  /** Warmth 0..1 derived from latest edit timestamp. */
  warmth: number;
  /** Closed SVG polygon path in mini-map pixel coordinates. */
  polygonPath: string;
  /** Center of the territory in mini-map pixel coordinates. */
  cx: number;
  cy: number;
  /** Mini hex radius proportional to territory footprint. */
  dotR: number;
}

export interface MiniMapLayout {
  width: number;
  height: number;
  territories: MiniMapTerritory[];
}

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

/**
 * Mirrors HexMap's real root-level territory layout into a compact corner mini-map (`~180×112`).
 * Each territory keeps its real proportional honeycomb silhouette from `landOf(layLevel(tree, ROOT))`.
 */
export function buildCornerMiniMapLayout(
  graph: RepoGraphPayload | null,
  width = 180,
  height = 84,
  nowSec = Date.now() / 1000
): MiniMapLayout {
  if (!graph?.available || !graph.parts?.length) {
    return { width, height, territories: [] };
  }

  // Build pure file/part tree (no chat clutter in the territory silhouette)
  const tree = buildHexTree(graph, {}, [], {}, nowSec);
  const boxes = layLevel(tree, ROOT);
  const pieces = landOf(boxes);
  const partPieces = pieces.filter((p) => p.box.node.kind === 'part' || p.box.node.kind === 'file');
  if (partPieces.length === 0) {
    return { width, height, territories: [] };
  }

  const allPts: Array<[number, number]> = [];
  const hulls = partPieces.map((p) => {
    const hull = around(p);
    for (const pt of hull) allPts.push(pt);
    if (hull.length === 0) {
      const b: HexBox = p.box;
      allPts.push([b.box.left, b.box.top], [b.box.left + b.box.width, b.box.top + b.box.height]);
    }
    return { piece: p, hull };
  });

  const minX = Math.min(...allPts.map((pt) => pt[0]));
  const maxX = Math.max(...allPts.map((pt) => pt[0]));
  const minY = Math.min(...allPts.map((pt) => pt[1]));
  const maxY = Math.max(...allPts.map((pt) => pt[1]));
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const padX = 12;
  const padY = 10;
  const scale = Math.min((width - padX * 2) / spanX, (height - padY * 2) / spanY);
  const offsetX = width / 2 - ((minX + maxX) / 2) * scale;
  const offsetY = height / 2 - ((minY + maxY) / 2) * scale;

  const project = ([x, y]: [number, number]): [number, number] => [x * scale + offsetX, y * scale + offsetY];

  const fileCountByPartId = new Map<string, number>();
  for (const p of graph.parts) {
    if (p.id) fileCountByPartId.set(p.id, Math.max(p.fileCount, p.files.length));
  }

  const territories: MiniMapTerritory[] = hulls.map(({ piece, hull }) => {
    const node = piece.box.node;
    const partId = node.id.startsWith('part:') ? node.id.slice('part:'.length) : node.id;
    const pts = hull.map(project);
    const polygonPath =
      pts.length >= 3
        ? `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`
        : '';
    const [cx, cy] = project([piece.box.x, piece.box.y]);
    const fileCount = fileCountByPartId.get(partId) ?? Math.max(1, node.inside);
    return {
      partId,
      nodeId: node.id,
      label: node.label,
      about: node.about,
      fileCount,
      warmth: warmthFromTimestamp(node.at, nowSec),
      polygonPath,
      cx,
      cy,
      dotR: Math.min(7, Math.max(3, 2.4 + Math.sqrt(fileCount) * 0.95)),
    };
  });

  return { width, height, territories };
}
