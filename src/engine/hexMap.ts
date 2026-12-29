/**
 * The project as hexagons inside hexagons: the project holds its parts, a part its files, a file its classes, and every one
 * of them the chats about it, which hold their own chats. One rule draws every level, so going into a hexagon shows the
 * same kind of map again.
 */
import { liesBack, type WorkNode } from './workGraph';

/** `more` holds the files that do not fit on the level of its parent. */
export type HexKind = 'root' | 'part' | 'file' | 'code' | 'chat' | 'more';
export type LoopStep = 'ok' | 'bad' | 'now';

export interface HexNode {
  id: string;
  parent: string | null;
  kind: HexKind;
  label: string;
  about: string;
  /** Last change, in seconds. */
  at: number;
  /** How many things are inside, also when they are not loaded yet. */
  inside: number;
  status?: WorkNode['status'];
  /** The steps of the last round of a chat's loop. */
  loop?: LoopStep[];
  round?: number;
  /** A chat of before, or of another app: opened by this key. */
  pastKey?: string;
  /** Territory (`part:...`) and file (`file:...`) ids directly touched by this chat. */
  touchedTargets?: string[];
  /** How many files it changed, also those that are not on the map yet. */
  changed?: number;
}

export type HexTree = ReadonlyMap<string, HexNode>;

export interface RepoGraphPayload {
  available: boolean;
  reason?: string;
  project?: string;
  about?: string;
  explained?: boolean;
  parts?: Array<{
    id: string;
    label: string;
    parent: string | null;
    about: string;
    fileCount: number;
    files: Array<[path: string, at: number, inside: number, about?: string]>;
    last: { subject: string; at: number };
  }>;
  /** Static import edges `[fromPath, toPath]` between files inside the project. */
  links?: Array<[from: string, to: string]>;
}

export interface InsideFile {
  id: string;
  parent: string;
  label: string;
  about: string;
}

export const ROOT = 'root';
const partId = (id: string) => `part:${id}`;
const fileId = (path: string) => `file:${path}`;

const LEVEL = 40; // things on one level: more cannot be read

/**
 * Files that do not fit on their level go one step further in, behind a hexagon that says how many there are: the latest
 * stay in front, the rest are in the order of their names, in groups when there are many.
 */
function foldFiles(tree: Map<string, HexNode>, parts: NonNullable<RepoGraphPayload['parts']>): void {
  const held = new Map<string, HexNode[]>();
  for (const n of tree.values()) {
    if (!n.parent) continue;
    const kids = held.get(n.parent);
    if (kids) kids.push(n);
    else held.set(n.parent, [n]);
  }
  for (const p of parts) {
    const id = p.id ? partId(p.id) : ROOT;
    const kids = held.get(id) ?? [];
    const files = kids.filter((n) => n.kind === 'file').sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    const others = kids.length - files.length;
    // Beside whole parts single files would drown: those of the project itself are always one step in
    const keep = id === ROOT && parts.length > 1 ? 0 : kids.length <= LEVEL ? files.length : Math.max(0, LEVEL - 1 - others);
    const rest = files.slice(keep);
    const count = rest.length + Math.max(0, p.fileCount - p.files.length);
    if (rest.length === 0) continue;
    const more: HexNode = { id: `more:${id}`, parent: id, kind: 'more', label: keep > 0 ? `+${count} files` : `${count} files`, about: '', at: rest[0].at, inside: count };
    tree.set(more.id, more);
    if (rest.length <= LEVEL) {
      for (const f of rest) f.parent = more.id;
      continue;
    }
    rest.sort((a, b) => a.id.localeCompare(b.id));
    const groups = Math.min(LEVEL, Math.ceil(rest.length / (LEVEL - 4)));
    // Their folder, and a "test_" in front of nearly all of them, say nothing
    const folder = `file:${p.id ? `${p.id}/` : ''}`.length;
    const first = /^[a-z]+[_-]/i.exec(rest[rest.length >> 1].id.slice(folder))?.[0] ?? '';
    const common = first && rest.filter((n) => n.id.startsWith(first, folder)).length > rest.length * 0.8 ? first : '';
    const short = (n: HexNode) => n.id.slice(folder + (n.id.startsWith(common, folder) ? common.length : 0)).replace(/\.\w+$/, '').slice(0, 7);
    for (let g = 0; g < groups; g++) {
      const own = rest.slice(Math.floor((g * rest.length) / groups), Math.floor(((g + 1) * rest.length) / groups));
      const group: HexNode = {
        id: `more:${id}:${g}`,
        parent: more.id,
        kind: 'more',
        label: `${short(own[0])} – ${short(own[own.length - 1])}`,
        about: `${own.length} files`,
        at: Math.max(...own.map((f) => f.at)),
        inside: own.length,
      };
      tree.set(group.id, group);
      for (const f of own) f.parent = group.id;
    }
  }
}

/** Where a chat hangs: under the chat that opened it, else in the part it was sent from, else where it changed most. */
export function buildHexTree(
  graph: RepoGraphPayload,
  insides: Readonly<Record<string, readonly InsideFile[]>>,
  chats: ReadonlyArray<{ node: WorkNode; pastKey?: string }>,
  sentFrom: Readonly<Record<string, string>>,
  nowSec: number
): Map<string, HexNode> {
  const tree = new Map<string, HexNode>();
  const parts = graph.parts ?? [];
  tree.set(ROOT, { id: ROOT, parent: null, kind: 'root', label: graph.project ?? '', about: graph.about ?? '', at: nowSec, inside: 0 });
  const partOfFile = new Map<string, string>();
  for (const p of parts) {
    if (p.id) tree.set(partId(p.id), { id: partId(p.id), parent: p.parent ? partId(p.parent) : ROOT, kind: 'part', label: p.label, about: p.about, at: p.last.at, inside: Math.max(0, p.fileCount ?? 0) });
    for (const [path, at, inside, about] of p.files) {
      const parent = p.id ? partId(p.id) : ROOT;
      partOfFile.set(path, parent);
      tree.set(fileId(path), { id: fileId(path), parent, kind: 'file', label: path.slice(path.lastIndexOf('/') + 1), about: about ?? '', at, inside });
      for (const c of insides[path] ?? []) {
        tree.set(`code:${c.id}`, { id: `code:${c.id}`, parent: c.parent === path ? fileId(path) : `code:${c.parent}`, kind: 'code', label: c.label, about: c.about, at, inside: 0 });
      }
    }
  }
  const ids = new Set(chats.map((c) => c.node.id));
  const byFolder = (path: string): string | undefined => {
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
      const id = partId(path.slice(0, at));
      if (tree.has(id)) return id;
    }
    return undefined;
  };
  for (const { node, pastKey } of chats) {
    const above = [node.openedBy, ...node.parentIds].find((id) => id && ids.has(id) && id !== node.id);
    const votes = new Map<string, number>();
    const touched = new Set<string>();
    for (const f of node.files) {
      const fNodeId = fileId(f.path);
      if (tree.has(fNodeId)) touched.add(fNodeId);
      const home = partOfFile.get(f.path) ?? byFolder(f.path);
      if (home) {
        votes.set(home, (votes.get(home) ?? 0) + 1);
        touched.add(home);
      }
    }
    const most = [...votes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
    const from = sentFrom[node.id];
    if (from && tree.has(from)) touched.add(from);
    tree.set(`chat:${node.id}`, {
      id: `chat:${node.id}`,
      parent: above ? `chat:${above}` : from && tree.has(from) ? from : (most ?? ROOT),
      kind: 'chat',
      label: node.title.replace(/^\[[^\]]+\]\s+(?=\S)/, ''),
      about: '',
      at: nowSec - node.updatedMinutesAgo * 60,
      inside: 0,
      status: node.status,
      ...loopOf(node.loopPath ?? [], node.status),
      ...(pastKey ? { pastKey } : {}),
      ...(touched.size > 0 ? { touchedTargets: [...touched] } : {}),
      ...(node.files.length > 0 ? { changed: node.files.length } : {}),
    });
  }
  // A chat whose chain of parents runs in a circle, or ends nowhere, hangs on the project
  for (const n of tree.values()) {
    const seen = new Set<string>();
    for (let at: HexNode | undefined = n; at && at.id !== ROOT; at = at.parent ? tree.get(at.parent) : undefined) {
      if (seen.has(at.id) || !at.parent || !tree.has(at.parent)) {
        n.parent = ROOT;
        break;
      }
      seen.add(at.id);
    }
  }
  foldFiles(tree, parts);
  const held = new Map<string, number>();
  for (const n of tree.values()) if (n.parent) held.set(n.parent, (held.get(n.parent) ?? 0) + 1);
  for (const n of tree.values()) n.inside = Math.max(n.inside, held.get(n.id) ?? 0);
  return tree;
}

/** `do rules check fix check` is two rounds: a check that is followed by a fix failed. */
export function loopOf(path: readonly string[], status: WorkNode['status']): { loop: LoopStep[]; round: number } {
  const rounds: string[][] = [[]];
  for (const step of path) {
    if (step === 'fix' || step === 'continue' || step === 'stronger') rounds.push([]);
    rounds[rounds.length - 1].push(step);
  }
  const last = rounds[rounds.length - 1];
  const loop: LoopStep[] = last.map(() => 'ok');
  if (loop.length === 0) loop.push('ok');
  if (status === 'running' || status === 'queued') loop[loop.length - 1] = 'now';
  if (status === 'red') loop[loop.length - 1] = 'bad';
  return { loop, round: rounds.length };
}

export function inside(tree: HexTree, id: string): HexNode[] {
  const order = { chat: 0, part: 1, root: 1, file: 2, code: 2, more: 3 };
  const out = [...tree.values()].filter((n) => n.parent === id);
  const code = out.length > 0 && out.every((n) => n.kind === 'code'); // the order they are written in
  return code ? out : out.sort((a, b) => order[a.kind] - order[b.kind] || (a.kind === 'more' ? 0 : b.at - a.at) || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

export function pathTo(tree: HexTree, id: string): HexNode[] {
  const out: HexNode[] = [];
  for (let n = tree.get(id); n; n = n.parent ? tree.get(n.parent) : undefined) out.unshift(n);
  return out;
}

export const isWorking = (n: HexNode): boolean => n.kind === 'chat' && n.status === 'running';

/** Ids of everything with an agent at work in it. */
export function atWork(tree: HexTree): Map<string, number> {
  const out = new Map<string, number>();
  for (const n of tree.values()) if (isWorking(n)) for (const a of pathTo(tree, n.id)) out.set(a.id, (out.get(a.id) ?? 0) + 1);
  return out;
}

// ---- Layout -------------------------------------------------------------------------------------------------------

export const HEX = 14; // the size of every hexagon: a file, a chat, a tile of the land
const S3 = Math.sqrt(3);
const SHOWN = 37; // up to a 3-ring honeycomb so large territories visibly dwarf 1–2 file parts

export interface HexBox {
  node: HexNode;
  /** The one gone into, or a folder of folders whose parts are drawn as well. */
  hub: boolean;
  /** What it is inside of on this level. */
  joined: string | null;
  /** Whether it has land of its own; the one gone into has none, it is the outline around all of them. */
  piece: boolean;
  /** Middle of what is written and drawn for it. */
  x: number;
  y: number;
  comb: { at: Array<[number, number]>; width: number; height: number };
  /** What the comb is made of; empty for a thing with nothing in it, which is one hexagon itself. */
  cells: HexNode[];
  lines: string[];
  box: { left: number; top: number; width: number; height: number };
}

export function comb(count: number, r = HEX): HexBox['comb'] {
  const cells: Array<[number, number]> = [[0, 0]];
  const dirs = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  for (let ring = 1; cells.length < count; ring++) {
    let [q, s] = [-ring, ring];
    for (const [dq, ds] of dirs)
      for (let i = 0; i < ring && cells.length < count; i++) {
        cells.push([q, s]);
        q += dq;
        s += ds;
      }
  }
  const at = cells.map(([q, s]): [number, number] => [r * S3 * (q + s / 2), r * 1.5 * s]);
  const xs = at.map((p) => p[0]);
  const ys = at.map((p) => p[1]);
  const [l, t, w, h] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  return { at: at.map(([x, y]) => [x - l - w / 2, y - t - h / 2]), width: w + r * S3, height: h + r * 2 };
}

/** Lines of about the same length, at most `max` of them; the last one says when there was more. */
export function shortLines(text: string, width: number, max: number): string[] {
  const fold = (w: number) =>
    text.split(/\s+/).filter(Boolean).reduce<string[]>((out, word) => {
      const last = out[out.length - 1];
      if (last !== undefined && last.length + word.length < w) out[out.length - 1] = `${last} ${word}`;
      else out.push(word);
      return out;
    }, []);
  const full = fold(width);
  if (full.length <= 1) return full;
  if (full.length > max) return [...full.slice(0, max - 1), `${full[max - 1].replace(/[\s(,.:;&]+$/, '')}…`];
  for (let w = Math.ceil(text.length / full.length); w < width; w++) if (fold(w).length === full.length) return fold(w);
  return full;
}

export const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

const opened = (tree: HexTree, n: HexNode) => n.kind === 'part' && inside(tree, n.id).filter((k) => k.kind === 'part').length >= 3;

// ---- The board: one plane, seen a little from above and a little from the side. Whatever lies on it goes through
// onScreen(); only text stands up and faces the reader. -----------------------------------------------------------

const TURN = (6 * Math.PI) / 180;
const [COS, SIN, TILT] = [Math.cos(TURN), Math.sin(TURN), 0.74];
const COLUMN = S3 * HEX;
const ROW = 1.5 * HEX;

export const onScreen = (u: number, v: number): [number, number] => [u * COS - v * SIN, (u * SIN + v * COS) * TILT];
export const onBoard = (x: number, y: number): [number, number] => [x * COS + (y / TILT) * SIN, (y / TILT) * COS - x * SIN];
export const tileAt = (q: number, r: number): [number, number] => [(q + (r & 1) / 2) * COLUMN, r * ROW];

/** The tile nearest to a point of the board. */
export function snap(u: number, v: number): [number, number] {
  const middle = Math.round(v / ROW);
  let best: [number, number] = [0, 0];
  let near = Infinity;
  for (let r = middle - 1; r <= middle + 1; r++) {
    const at = tileAt(Math.round(u / COLUMN - (r & 1) / 2), r);
    const d = Math.hypot(at[0] - u, at[1] - v);
    if (d < near) [near, best] = [d, at];
  }
  return best;
}

const GAP = 9;

function item(tree: HexTree, node: HexNode, joined: string, crowded: boolean, own?: HexNode[]): HexBox {
  const cells = (own ?? inside(tree, node.id).filter((n) => n.kind !== 'more')).slice(0, SHOWN);
  const realCount = own ? cells.length : Math.max(cells.length, node.inside);
  const c = comb(Math.max(1, Math.min(SHOWN, realCount)));
  // Size territory footprint proportionally to real file/child count rather than stretching tiny 1–2 file parts to fit long prose
  const footprint =
    node.kind === 'part'
      ? realCount <= 1
        ? c.width + 18
        : c.width + Math.min(46, Math.sqrt(realCount) * 7.2)
      : c.width + 14;
  const statePad = node.kind === 'part' ? 24 : node.kind === 'chat' ? 58 : 0;
  const labelCap = node.kind === 'part' && realCount <= 2 ? 14 : 22;
  const labelWidth = Math.min(labelCap, node.label.length) * 7.5 + statePad;
  const minW = node.kind === 'chat' ? 116 : node.kind === 'part' && realCount <= 2 ? 64 : 80;
  const width = Math.max(footprint, labelWidth, minW) + 8;
  // Wrap/truncate `about` to fit the actual territory width (full prose shown on hover when tight)
  const aboutChars = Math.max(11, Math.floor((width - 8) / 6.3));
  const maxLines = crowded || own || (node.kind === 'part' && realCount <= 2) ? 1 : 2;
  const lines = node.about ? shortLines(node.about, aboutChars, maxLines) : [];
  return {
    node,
    hub: Boolean(own),
    joined,
    piece: true,
    x: 0,
    y: 0,
    comb: c,
    cells,
    lines,
    box: { left: 0, top: 0, width, height: c.height * TILT + 22 + lines.length * 16 },
  };
}

interface Block {
  boxes: HexBox[];
  width: number;
  height: number;
}

/** Things in rows, like the words of a centred text; the rows about as long as each other. */
function rows(items: readonly HexBox[], count: number): Block {
  const full = items.reduce((sum, b) => sum + b.box.width + GAP, 0) / count;
  const lines: HexBox[][] = [[]];
  let filled = 0;
  for (const b of items) {
    const last = lines[lines.length - 1];
    if (last.length > 0 && lines.length < count && filled + (b.box.width + GAP) / 2 > full * lines.length) lines.push([b]);
    else last.push(b);
    filled += b.box.width + GAP;
  }
  const long = lines.map((l) => l.reduce((sum, b) => sum + b.box.width + GAP, -GAP));
  const high = lines.map((l) => Math.max(...l.map((b) => b.box.height)));
  const [width, height] = [Math.max(...long), high.reduce((a, b) => a + b + GAP, -GAP)];
  let y = -height / 2;
  const boxes = lines.flatMap((l, i) => {
    let x = -long[i] / 2;
    const middle = y + high[i] / 2;
    y += high[i] + GAP;
    return l.map((b) => {
      const at = { ...b, x: x + b.box.width / 2, y: middle };
      x += b.box.width + GAP;
      return at;
    });
  });
  return { boxes, width, height };
}

const moved = (b: Block, dx: number, dy: number): HexBox[] => b.boxes.map((o) => ({ ...o, x: o.x + dx, y: o.y + dy }));

function joinBlocks(a: Block, b: Block, beside: boolean): Block {
  if (beside) {
    const width = a.width + GAP + b.width;
    return { width, height: Math.max(a.height, b.height), boxes: [...moved(a, (a.width - width) / 2, 0), ...moved(b, (width - b.width) / 2, 0)] };
  }
  const height = a.height + GAP + b.height;
  return { width: Math.max(a.width, b.width), height, boxes: [...moved(a, 0, (a.height - height) / 2), ...moved(b, 0, (height - b.height) / 2)] };
}

/** The one that can be drawn largest on a wide screen. */
const best = (all: Block[]): Block => all.reduce((a, b) => (Math.max(b.width / 1160, b.height / 580) < Math.max(a.width / 1160, a.height / 580) ? b : a));
const ways = (items: readonly HexBox[]): Block[] => Array.from({ length: Math.min(10, items.length) }, (_, i) => rows(items, i + 1));

/** One level: everything inside the one that was gone into, side by side like the pieces of a puzzle. */
export function layLevel(tree: HexTree, focus: string): HexBox[] {
  const node = tree.get(focus);
  if (!node) return [];
  const all = inside(tree, focus);
  const parts = all.filter((n) => n.kind !== 'file');
  const list = node.kind === 'root' && parts.length > 0 ? parts : all;
  const open = all.find((n) => opened(tree, n));
  const crowded = list.length > 16;
  const others = list.filter((n) => n !== open).map((n) => item(tree, n, focus, crowded));
  let block: Block;
  if (open) {
    const own = inside(tree, open.id);
    const name = rows([item(tree, open, focus, false, own.filter((n) => n.kind === 'file'))], 1);
    const folder = ways(own.filter((n) => n.kind !== 'file').map((n) => item(tree, n, open.id, false))).map((w) => joinBlocks(name, w, false));
    block = others.length === 0 ? best(folder) : best(folder.flatMap((f) => ways(others).flatMap((o) => [joinBlocks(f, o, true), joinBlocks(f, o, false)])));
  } else block = others.length > 0 ? best(ways(others)) : rows([{ ...item(tree, node, focus, false, []), hub: false, lines: [] }], 1);
  const title: HexBox = { node, hub: true, joined: null, piece: false, x: 0, y: 0, comb: comb(1), cells: [], lines: shortLines(node.about, 90, 1), box: { left: 0, top: 0, width: 300, height: 50 } };
  // Rows follow the directions of the board, so that they lie on it like the tiles do
  const placed = block.boxes.map((b) => {
    const [x, y] = onScreen(b.x, b.y / (TILT * COS));
    return { ...b, x, y, box: { ...b.box, left: x - b.box.width / 2, top: y - b.box.height / 2 } };
  });
  // The name stands over the outline, clear of its highest tile
  const top = Math.min(...placed.map((b) => b.box.top)) - 100;
  return [{ ...title, y: top + 20, box: { ...title.box, left: -150, top } }, ...placed];
}

// ---- The land: every tile belongs to the nearest thing, so that the pieces fit together without a gap --------------

type Point = [number, number];
export interface Piece {
  box: HexBox;
  /** Middle of each tile, on the screen. */
  tiles: Point[];
  /** Its edges, clockwise, and the piece on the other side; null where the land ends. */
  edges: Array<{ from: Point; to: Point; beside: HexBox | null }>;
}

const CORNERS = Array.from({ length: 6 }, (_, i): Point => onScreen(HEX * Math.cos(-Math.PI / 2 + (i * Math.PI) / 3), HEX * Math.sin(-Math.PI / 2 + (i * Math.PI) / 3)));
export const TILE = CORNERS;

export function landOf(level: readonly HexBox[]): Piece[] {
  const boxes = level.filter((b) => b.piece);
  if (boxes.length === 0) return [];
  const REACH = 12;
  const [l, t] = [Math.min(...boxes.map((b) => b.box.left)) - 38, Math.min(...boxes.map((b) => b.box.top)) - 38];
  const [r, b] = [Math.max(...boxes.map((o) => o.box.left + o.box.width)) + 38, Math.max(...boxes.map((o) => o.box.top + o.box.height)) + 38];
  const ends = [onBoard(l, t), onBoard(r, t), onBoard(l, b), onBoard(r, b)];
  const [r0, r1] = [Math.floor(Math.min(...ends.map((e) => e[1])) / ROW), Math.ceil(Math.max(...ends.map((e) => e[1])) / ROW)];
  const [q0, q1] = [Math.floor(Math.min(...ends.map((e) => e[0])) / COLUMN) - 1, Math.ceil(Math.max(...ends.map((e) => e[0])) / COLUMN) + 1];
  const nearest = (x: number, y: number): [number, number] => {
    let [at, near] = [0, Infinity];
    boxes.forEach((o, i) => {
      const d = Math.hypot(Math.max(o.box.left - x, 0, x - o.box.left - o.box.width), Math.max(o.box.top - y, 0, y - o.box.top - o.box.height));
      if (d < near) [at, near] = [i, d];
    });
    return [at, near];
  };
  const owner = new Map<string, number>();
  for (let row = r0; row <= r1; row++) {
    const found: Array<[q: number, at: number]> = [];
    let [first, last] = [Infinity, -Infinity];
    for (let q = q0; q <= q1; q++) {
      const [at, near] = nearest(...onScreen(...tileAt(q, row)));
      found.push([q, at]);
      if (near <= REACH) [first, last] = [Math.min(first, q), q];
    }
    for (const [q, at] of found) if (q >= first && q <= last) owner.set(`${q},${row}`, at); // no bays and no holes
  }
  const pieces: Piece[] = boxes.map((box) => ({ box, tiles: [], edges: [] }));
  for (const [key, at] of owner) {
    const [q, row] = key.split(',').map(Number);
    const [x, y] = onScreen(...tileAt(q, row));
    pieces[at].tiles.push([x, y]);
    const o = row & 1;
    [[q + o, row - 1], [q + 1, row], [q + o, row + 1], [q + o - 1, row + 1], [q - 1, row], [q + o - 1, row - 1]].forEach(([a, c], i) => {
      const other = owner.get(`${a},${c}`);
      if (other === at) return;
      const [from, to] = [CORNERS[i], CORNERS[(i + 1) % 6]];
      pieces[at].edges.push({ from: [x + from[0], y + from[1]], to: [x + to[0], y + to[1]], beside: other === undefined ? null : boxes[other] });
    });
  }
  return pieces;
}

/** The longest closed line along the edges of a piece. */
export function around(piece: Piece): Point[] {
  const key = (p: Point) => p.map(Math.round).join();
  const next = new Map(piece.edges.map((e) => [key(e.from), e]));
  let longest: Point[] = [];
  while (next.size > longest.length) {
    const line: Point[] = [];
    let at = next.keys().next().value;
    for (let e = at === undefined ? undefined : next.get(at); e; e = next.get(at!)) {
      line.push(e.from);
      next.delete(at!);
      at = key(e.to);
    }
    if (line.length > longest.length) longest = line;
  }
  return longest;
}

export interface HexLinkEdge {
  fromId: string;
  toId: string;
  weight: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
}

/**
 * Projects file-to-file static import edges (`[fromPath, toPath]`) onto the currently visible
 * HexBoxes on this zoom level (folding files up to their containing part when viewing root,
 * or showing direct file-to-file links when zoomed inside a folder).
 */
export function visibleLinksAtLevel(
  tree: HexTree,
  boxes: readonly HexBox[],
  rawLinks: ReadonlyArray<readonly [string, string]>
): HexLinkEdge[] {
  if (rawLinks.length === 0 || boxes.length === 0) return [];
  const boxById = new Map<string, HexBox>();
  for (const b of boxes) {
    if (b.piece && b.node.kind !== 'more') boxById.set(b.node.id, b);
  }
  if (boxById.size === 0) return [];

  const resolveVisible = (filePath: string): HexBox | null => {
    let cur: HexNode | undefined = tree.get(`file:${filePath}`);
    let guard = 0;
    while (cur && guard++ < 12) {
      const hit = boxById.get(cur.id);
      if (hit) return hit;
      cur = cur.parent ? tree.get(cur.parent) : undefined;
    }
    return null;
  };

  const agg = new Map<string, { from: HexBox; to: HexBox; weight: number }>();
  for (const [fromPath, toPath] of rawLinks) {
    const from = resolveVisible(fromPath);
    const to = resolveVisible(toPath);
    if (!from || !to || from.node.id === to.node.id) continue;
    const key = `${from.node.id}->${to.node.id}`;
    const existing = agg.get(key);
    if (existing) existing.weight++;
    else agg.set(key, { from, to, weight: 1 });
  }

  const edges: HexLinkEdge[] = [];
  for (const { from, to, weight } of agg.values()) {
    const x1 = from.x;
    const y1 = from.y - 12;
    const x2 = to.x;
    const y2 = to.y - 12;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy) || 1;
    const bend = Math.min(46, Math.max(14, dist * 0.16));
    edges.push({
      fromId: from.node.id,
      toId: to.node.id,
      weight,
      x1,
      y1,
      x2,
      y2,
      cx: (x1 + x2) / 2 - (dy / dist) * bend,
      cy: (y1 + y2) / 2 + (dx / dist) * bend,
    });
  }
  return edges;
}

export interface TerritoryChatPin {
  chatId: string;
  node: HexNode;
  color: string;
  pulsing: boolean;
}

/** Status color palette for live chat pins on HexMap territories. */
export function chatPinStyle(status: WorkNode['status'] | undefined, isPast = false): { color: string; pulsing: boolean } {
  if (isPast) return { color: '#8C8C85', pulsing: false };
  switch (status) {
    case 'running':
      return { color: '#F5F5F2', pulsing: true };
    case 'needs_you':
      return { color: '#D97757', pulsing: false };
    case 'red':
      return { color: '#E06C65', pulsing: false };
    case 'done':
    case 'proven':
      return { color: '#6FB592', pulsing: false };
    default:
      return { color: '#B5B5AE', pulsing: false };
  }
}

const PIN_PRIORITY: Record<string, number> = {
  running: 0,
  needs_you: 1,
  red: 2,
  queued: 3,
  done: 4,
  proven: 5,
  pinned: 6,
};

/**
 * Resolves live chat pins onto the currently visible territory pieces (`part` / `file`),
 * skipping chats that are already rendered as top-level chat boxes on this level.
 */
export function territoryChats(
  tree: HexTree,
  boxes: readonly HexBox[]
): Map<string, TerritoryChatPin[]> {
  const visibleTerritories = new Set<string>();
  const visibleBoxIds = new Set<string>();
  for (const b of boxes) {
    if (!b.piece) continue;
    visibleBoxIds.add(b.node.id);
    if (b.node.kind === 'part' || b.node.kind === 'file' || b.node.kind === 'more') {
      visibleTerritories.add(b.node.id);
    }
  }

  const out = new Map<string, TerritoryChatPin[]>();
  if (visibleTerritories.size === 0) return out;

  for (const n of tree.values()) {
    if (n.kind !== 'chat' || visibleBoxIds.has(n.id)) continue;
    const matched = new Set<string>();
    const addPin = (targetId: string) => {
      if (matched.has(targetId) || !visibleTerritories.has(targetId)) return;
      matched.add(targetId);
      const list = out.get(targetId) ?? [];
      const style = chatPinStyle(n.status, liesBack(n.pastKey, n.status));
      list.push({
        chatId: n.id.startsWith('chat:') ? n.id.slice('chat:'.length) : n.id,
        node: n,
        color: style.color,
        pulsing: style.pulsing,
      });
      out.set(targetId, list);
    };

    if (n.touchedTargets && n.touchedTargets.length > 0) {
      for (const tid of n.touchedTargets) {
        let cur: HexNode | undefined = tree.get(tid);
        let guard = 0;
        while (cur && guard++ < 12) {
          if (visibleTerritories.has(cur.id)) {
            addPin(cur.id);
            break;
          }
          cur = cur.parent ? tree.get(cur.parent) : undefined;
        }
      }
    }

    if (matched.size === 0) {
      let cur: HexNode | undefined = n.parent ? tree.get(n.parent) : undefined;
      let guard = 0;
      while (cur && guard++ < 12) {
        if (visibleTerritories.has(cur.id)) {
          addPin(cur.id);
          break;
        }
        cur = cur.parent ? tree.get(cur.parent) : undefined;
      }
    }
  }

  for (const list of out.values()) {
    list.sort(
      (a, b) =>
        (PIN_PRIORITY[a.node.status ?? 'pinned'] ?? 9) - (PIN_PRIORITY[b.node.status ?? 'pinned'] ?? 9) ||
        b.node.at - a.node.at ||
        a.chatId.localeCompare(b.chatId)
    );
  }
  return out;
}


