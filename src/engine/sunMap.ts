/**
 * The project's files on its sun: the ground is laid with hexagons, every part of the project has its own piece of it, near
 * where it lies on the Files map, and one hexagon lights up for each file that is being changed.
 */
import { ROOT, buildHexTree, layLevel, type RepoGraphPayload } from './hexMap';

export interface Sun {
  cx: number;
  cy: number;
  r: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SunTile {
  corners: Array<[number, number]>;
  x: number;
  y: number;
  /** Place in `parts`; -1 for the ground at the rim and under the words. */
  part: number;
  /** 0 right beside the words, 1 well away from them. */
  clear: number;
}

export interface SunPart {
  /** '' for the files that lie in no folder. */
  id: string;
  label: string;
  fileCount: number;
  /** Its hexagons, from its middle outwards. */
  tiles: number[];
}

export interface SunMap {
  tiles: SunTile[];
  parts: SunPart[];
}

export interface SunName {
  part: number;
  label: string;
  x: number;
  y: number;
}

const S3 = Math.sqrt(3);
const SIZES = [15, 13, 11];

/** Hexagons laid on a ball: they get narrow towards its rim. */
function ground(sun: Sun, r: number, view: Rect): Array<SunTile & { face: number }> {
  const onBall = (x: number, y: number): [number, number] => {
    const far = Math.hypot(x, y);
    const k = far ? (sun.r * Math.sin(Math.min(far / sun.r, Math.PI / 2))) / far : 1;
    return [sun.cx + x * k, sun.cy + y * k];
  };
  const out: Array<SunTile & { face: number }> = [];
  const reach = (sun.r * Math.PI) / 2 - r * 0.6;
  const rows = Math.ceil(reach / (1.5 * r));
  const columns = Math.ceil(reach / (S3 * r)) + 1;
  for (let j = -rows; j <= rows; j++)
    for (let i = -columns; i <= columns; i++) {
      const [u, v] = [(i + (j & 1) / 2) * S3 * r, j * 1.5 * r];
      const far = Math.hypot(u, v);
      if (far > reach) continue;
      const [x, y] = onBall(u, v);
      if (x < view.left - r || x > view.right + r || y < view.top - r || y > view.bottom + r) continue;
      const corners = [0, 1, 2, 3, 4, 5].map((k) => {
        const a = -Math.PI / 2 + (k * Math.PI) / 3;
        return onBall(u + (r - 0.6) * Math.cos(a), v + (r - 0.6) * Math.sin(a));
      });
      out.push({ corners, x, y, part: -1, clear: 1, face: Math.cos(far / sun.r) });
    }
  return out;
}

interface Seed {
  id: string;
  label: string;
  fileCount: number;
  u: number;
  v: number;
}

/** The pieces of the Files map with their places on it, from 0 to 1. */
function seedsOf(graph: RepoGraphPayload): Seed[] {
  const counts = new Map((graph.parts ?? []).map((p) => [p.id, Math.max(p.fileCount, p.files.length)]));
  const boxes = layLevel(buildHexTree(graph, {}, [], {}, 0), ROOT).filter((b) => b.piece && (b.node.kind === 'part' || b.node.id === `more:${ROOT}`));
  const [xs, ys] = [boxes.map((b) => b.x), boxes.map((b) => b.y)];
  const place = (n: number, all: number[]) => (n - Math.min(...all)) / (Math.max(...all) - Math.min(...all) || 1);
  return boxes.map((b) => {
    const id = b.node.kind === 'part' ? b.node.id.slice('part:'.length) : '';
    // A folder of folders counts what is in them, unless they have a piece of their own
    const inside = [...counts].filter(([p]) => p.startsWith(`${id}/`) && !boxes.some((o) => o.node.id === `part:${p}`));
    const fileCount = (counts.get(id) ?? 0) + (id ? inside.reduce((sum, [, n]) => sum + n, 0) : 0);
    return { id, label: id ? b.node.label : 'Root', fileCount, u: place(b.x, xs), v: place(b.y, ys) };
  });
}

/** Gives every hexagon to a part: as many as it has files for, near its place, and no part in pieces. */
function share(tiles: SunTile[], seeds: readonly Seed[]): SunPart[] {
  const weight = seeds.map((s) => s.fileCount ** 0.62 + 1.5); // a part with 369 files is large, and leaves room for one with 9
  const total = weight.reduce((a, b) => a + b, 0);
  const least = tiles.length >= seeds.length * 2 ? 2 : 1;
  const room = weight.map((w) => Math.max(least, Math.floor((w / total) * tiles.length)));
  const large = [...seeds.keys()].sort((a, b) => weight[b] - weight[a]);
  let left = tiles.length - room.reduce((a, b) => a + b, 0);
  for (let i = 0; left !== 0; i++) {
    const k = large[i % large.length];
    if (left > 0) [room[k], left] = [room[k] + 1, left - 1];
    else if (room[k] > least) [room[k], left] = [room[k] - 1, left + 1];
  }

  // The words cut the ground in two, so places are counted in hexagons from top to bottom, not in height
  const byHeight = [...tiles].sort((a, b) => a.y - b.y || a.x - b.x);
  const at: Array<{ x: number; y: number }> = [];
  let from = 0;
  for (const k of [...seeds.keys()].sort((a, b) => seeds[a].v - seeds[b].v || seeds[a].u - seeds[b].u)) {
    const own = byHeight.slice(from, from + room[k]);
    from += room[k];
    const xs = own.map((t) => t.x);
    const [min, max] = [Math.min(...xs), Math.max(...xs)];
    at[k] = { x: min + (max - min) * (0.25 + 0.5 * seeds[k].u), y: own.reduce((sum, t) => sum + t.y, 0) / own.length };
  }
  const far = (t: { x: number; y: number }, k: number) => (t.x - at[k].x) ** 2 + (t.y - at[k].y) ** 2;
  const free = [...room];
  const near = tiles.flatMap((t, i) => seeds.map((_, k) => [far(t, k), i, k] as const)).sort((a, b) => a[0] - b[0]);
  for (const [, i, k] of near) {
    if (tiles[i].part >= 0 || free[k] === 0) continue;
    tiles[i].part = k;
    free[k]--;
  }
  for (let round = 0, changed = true; changed && round < 40; round++) {
    changed = false;
    for (let i = 0; i < tiles.length; i++)
      for (let j = i + 1; j < tiles.length; j++) {
        const [a, b] = [tiles[i], tiles[j]];
        if (a.part === b.part || far(a, b.part) + far(b, a.part) >= far(a, a.part) + far(b, b.part) - 1e-6) continue;
        [a.part, b.part] = [b.part, a.part];
        changed = true;
      }
  }
  return seeds.map((s, k) => {
    const own = tiles.flatMap((t, i) => (t.part === k ? [i] : []));
    const middle = { x: own.reduce((sum, i) => sum + tiles[i].x, 0) / own.length, y: own.reduce((sum, i) => sum + tiles[i].y, 0) / own.length };
    const off = (i: number, p: { x: number; y: number }) => (tiles[i].x - p.x) ** 2 + (tiles[i].y - p.y) ** 2;
    const first = tiles[own.reduce((best, i) => (off(i, middle) < off(best, middle) ? i : best), own[0])];
    return { id: s.id, label: s.label, fileCount: s.fileCount, tiles: own.sort((a, b) => off(a, first) - off(b, first) || a - b) };
  });
}

/** `use`: where files may lie on the sun. `words`: what is written on it already. */
export function sunMap(graph: RepoGraphPayload | null, sun: Sun, view: Rect, use: Rect, words: Rect): SunMap {
  if (!graph?.available || !graph.parts?.length) return { tiles: [], parts: [] };
  const seeds = seedsOf(graph).filter((s) => s.fileCount > 0);
  if (seeds.length === 0) return { tiles: [], parts: [] };
  for (const size of SIZES) {
    const tiles = ground(sun, size, view).map((t) => {
      const [dx, dy] = [Math.max(0, words.left - t.x, t.x - words.right), Math.max(0, words.top - t.y, t.y - words.bottom)];
      return { ...t, clear: Math.min(1, 0.25 + Math.hypot(dx, dy) / 70) };
    });
    const usable = tiles.filter(
      (t) =>
        t.face > 0.42 && t.x > use.left && t.x < use.right && t.y > use.top && t.y < use.bottom && !(t.x > words.left - size && t.x < words.right + size && t.y > words.top - size && t.y < words.bottom + size)
    );
    if (usable.length < seeds.length * (size === SIZES[SIZES.length - 1] ? 1 : 4)) continue;
    const inUse = new Set<SunTile>(usable);
    return { parts: share(usable, seeds), tiles: [...usable, ...tiles.filter((t) => !inUse.has(t))] }; // parts count in this order
  }
  return { tiles: [], parts: [] }; // no room for a map that says anything
}

/** The hexagons that stand for these files, each for one. Files that are not on the map yet lie in their folder. */
export function litTiles(map: SunMap, paths: readonly string[]): Map<number, string> {
  const out = new Map<number, string>();
  const taken = map.parts.map(() => 0);
  for (const path of [...new Set(paths.map((p) => p.replace(/^\.?\//, '')))].sort()) {
    let best = -1;
    map.parts.forEach((p, k) => {
      const holds = p.id === '' ? !path.includes('/') : path.startsWith(`${p.id}/`);
      if (holds && (best < 0 || p.id.length > map.parts[best].id.length)) best = k;
    });
    const tile = best < 0 ? undefined : map.parts[best].tiles[taken[best]++];
    if (tile !== undefined) out.set(tile, path);
  }
  return out;
}

const NAME = { char: 6.7, up: 11, down: 4 };

/** The names of these parts, each beside its lit hexagons where it covers nothing; one that has no such place is left out. */
export function sunNames(map: SunMap, lit: ReadonlySet<number>, shown: readonly number[], sun: Sun, use: Rect, words: Rect): SunName[] {
  const box = (corners: ReadonlyArray<[number, number]>): Rect => {
    const [xs, ys] = [corners.map((c) => c[0]), corners.map((c) => c[1])];
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  };
  const meet = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const busy = [words, ...[...lit].map((i) => box(map.tiles[i].corners))];
  const out: SunName[] = [];
  const order = [...shown].sort((a, b) => map.parts[b].tiles.filter((i) => lit.has(i)).length - map.parts[a].tiles.filter((i) => lit.has(i)).length || a - b);
  for (const part of order) {
    const { tiles, label } = map.parts[part];
    const own = tiles.filter((i) => lit.has(i));
    const b = box((own.length > 0 ? own : tiles.slice(0, 1)).flatMap((i) => map.tiles[i].corners));
    const half = (label.length * NAME.char) / 2;
    const [x, y] = [(b.left + b.right) / 2, (b.top + b.bottom) / 2 + 4];
    const places = [[x, b.bottom + 15], [x, b.top - 7], [b.left - half - 7, y], [b.right + half + 7, y], [x - half, b.bottom + 15], [x - half, b.top - 7]];
    for (const [px, py] of places) {
      const area = { left: px - half - 2, right: px + half + 2, top: py - NAME.up, bottom: py + NAME.down };
      const onSun = [area.top, area.bottom].every((v) => Math.hypot(area.left - sun.cx, v - sun.cy) < sun.r - 5);
      if (!onSun || area.right > use.right + 12 || area.top < use.top - 14 || area.bottom > use.bottom + 20 || busy.some((o) => meet(area, o))) continue;
      busy.push(area);
      out.push({ part, label, x: px, y: py });
      break;
    }
  }
  return out;
}
