/**
 * The project as hexagons inside hexagons: the project holds its parts, a part its files, a file its classes, and every one
 * of them the chats about it, which hold their own chats. One rule draws every level, so going into a hexagon shows the
 * same kind of map again.
 */
import { agentLine } from './agentLine';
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
      label: agentLine(node).replace(/^\[[^\]]+\]\s+(?=\S)/, ''),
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

/** A chat whose changes are not finished: two of them on one file are in each other's way. */
export const isOpen = (n: HexNode): boolean => n.kind === 'chat' && n.status !== undefined && ['running', 'queued', 'needs_you', 'red'].includes(n.status);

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

/** A smaller comb of a sub-folder, sitting on its parent island. */
export interface HexTerrace {
  node: HexNode;
  label: string;
  cells: HexNode[];
  comb: { at: Array<[number, number]>; width: number; height: number };
  /** Offset from the island middle, on the board, before the island is placed. */
  dx: number;
  dy: number;
  /** Middle of the terrace, on the screen, once the island is placed. */
  x: number;
  y: number;
}

export interface HexBox {
  node: HexNode;
  /** The one gone into, or a folder of folders whose parts are drawn as well. */
  hub: boolean;
  /** Its name as it is written here: whole, but for a long file name, which is cut in the middle. */
  label: string;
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
  /** Sub-folders drawn as smaller combs on this island. */
  terraces?: HexTerrace[];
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

const GAP = 56;

/** Width of a name on the map, and of the few words of its state behind it. */
export const nameWidth = (label: string): number =>
  [...label].reduce((sum, c) => sum + (/[MWmw]/.test(c) ? 12.6 : /[A-Z]/.test(c) ? 10.4 : /[ilIjtfr.,…'|-]/.test(c) ? 5.6 : 8.7), 0);
const STATE = { part: 44, chat: 58, root: 0, file: 0, code: 0, more: 0 };

/** The two ends of a name: what tells `hooks.test.ts` from `hooks.ts` is at the end. */
export function cutMiddle(name: string, most: number): string {
  if (name.length <= most) return name;
  const tail = Math.min(Math.ceil(most / 2), Math.max(0, name.length - (name.search(/[._-][^._-]*\.\w+$|\.\w+$/) + 1 || name.length)) + 1);
  return `${name.slice(0, most - 1 - tail)}…${name.slice(-tail).replace(/^[._-]+/, '')}`;
}

/** What the hexagons of a thing stand for: the latest in it, and always the files that an open chat changes, however deep they are folded. */
function tilesOf(tree: HexTree, id: string): HexNode[] {
  const latest = inside(tree, id).filter((n) => n.kind !== 'more').slice(0, SHOWN);
  const busy = new Set<HexNode>();
  for (const chat of tree.values()) {
    if (!isOpen(chat)) continue;
    for (const target of chat.touchedTargets ?? []) {
      if (!target.startsWith('file:')) continue;
      const path = pathTo(tree, target);
      const next = path[path.findIndex((n) => n.id === id) + 1];
      if (path.some((n) => n.id === id) && next) busy.add(next.kind === 'more' ? path[path.length - 1] : next);
    }
  }
  const hidden = [...busy].filter((n) => !latest.includes(n)).sort((a, b) => a.id.localeCompare(b.id));
  let over = latest.length + hidden.length - SHOWN;
  const stay = [...latest].reverse().filter((n) => busy.has(n) || over-- <= 0).reverse(); // the oldest make room
  return [...stay, ...hidden].slice(0, SHOWN);
}

function item(tree: HexTree, node: HexNode, joined: string, crowded: boolean, own?: HexNode[]): HexBox {
  const cells = (own ?? tilesOf(tree, node.id)).slice(0, SHOWN);
  const realCount = own ? cells.length : Math.max(cells.length, node.inside);
  const c = comb(Math.max(1, Math.min(SHOWN, realCount)));
  const label = node.kind === 'chat' ? cut(node.label, 24) : node.kind === 'file' || node.kind === 'code' ? cutMiddle(node.label, crowded ? 19 : 24) : node.label;
  // As wide as its name or its comb, whichever is wider; with room beside the comb for the marks of chats
  const width = Math.max(c.width + 2 * PIN.room, nameWidth(label) + STATE[node.kind], 72) + 8;
  // About text stays off the island floor; hover and the selection card carry it.
  return {
    node,
    hub: Boolean(own),
    label,
    joined,
    piece: true,
    x: 0,
    y: 0,
    comb: c,
    cells,
    lines: [],
    box: { left: 0, top: 0, width, height: c.height * TILT + 34 },
  };
}

/** Where the hexagons of a thing stand: on the tiles of the land, not between them. */
export function combSpots(b: HexBox): Array<[number, number]> {
  if (b.terraces?.length) return b.terraces.flatMap((t) => terraceSpots(t));
  return spotsOf(b.x, b.box.top, b.comb);
}

function spotsOf(x: number, top: number, c: HexBox['comb']): Array<[number, number]> {
  const [u, v] = onBoard(x, top + (c.height * TILT) / 2 + 3);
  const [first] = c.at;
  const [su, sv] = snap(u + first[0], v + first[1]);
  return c.at.map((p) => onScreen(su + p[0] - first[0], sv + p[1] - first[1]));
}

/** Where the hexagons of one terrace stand. */
export function terraceSpots(t: HexTerrace): Array<[number, number]> {
  const top = t.y - (t.comb.height * TILT) / 2;
  return spotsOf(t.x, top, t.comb);
}

const PIN = { step: 13, room: 16 };

/** Where the marks of chats stand: beside the hexagons of their own piece, in a second column when it is low. */
export function pinSpots(b: HexBox, count: number): Array<[number, number]> {
  const comb = combSpots(b);
  const [up, down] = [Math.min(...comb.map((c) => c[1])), Math.max(...comb.map((c) => c[1]))];
  const right = Math.max(...comb.map((c) => c[0])) + HEX + 9;
  const high = Math.max(1, Math.floor((down - up) / PIN.step) + 1);
  const top = (up + down) / 2 - 3 - ((Math.min(high, count) - 1) * PIN.step) / 2; // half way down: far from the names above and below
  return Array.from({ length: count }, (_, i) => [right + Math.floor(i / high) * PIN.step, top + (i % high) * PIN.step]);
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
const best = (all: Block[], aspect = 2): Block => all.reduce((a, b) => (Math.max(b.width / aspect, b.height) < Math.max(a.width / aspect, a.height) ? b : a));
const ways = (items: readonly HexBox[]): Block[] => Array.from({ length: Math.min(10, items.length) }, (_, i) => rows(items, i + 1));

/** One level: everything inside the one that was gone into, side by side like the pieces of a puzzle. */
export function layLevel(tree: HexTree, focus: string, aspect = 2): HexBox[] {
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
    block = others.length === 0 ? best(folder, aspect) : best(folder.flatMap((f) => ways(others).flatMap((o) => [joinBlocks(f, o, true), joinBlocks(f, o, false)])), aspect);
  } else block = others.length > 0 ? best(ways(others), aspect) : rows([{ ...item(tree, node, focus, false, []), hub: false, lines: [] }], 1);
  const title: HexBox = { node, hub: true, label: node.label, joined: null, piece: false, x: 0, y: 0, comb: comb(1), cells: [], lines: [], box: { left: 0, top: 0, width: 300, height: 12 } };
  // Rows follow the directions of the board, so that they lie on it like the tiles do
  const placed = block.boxes.map((b) => {
    const [x, y] = onScreen(b.x, b.y / (TILT * COS));
    return { ...b, x, y, box: { ...b.box, left: x - b.box.width / 2, top: y - b.box.height / 2 } };
  });
  const top = Math.min(...placed.map((b) => b.box.top)) - (node.kind === 'root' ? 28 : 40);
  return [{ ...title, y: top + 8, box: { ...title.box, left: -150, top } }, ...placed];
}

const TERRACE = 7; // hexagons of one sub-folder on its parent island
const TERRACE_GAP = 22;

function childParts(tree: HexTree, id: string): HexNode[] {
  return inside(tree, id).filter((n) => n.kind === 'part');
}

function terraceOf(tree: HexTree, node: HexNode): HexTerrace {
  const cells = tilesOf(tree, node.id).slice(0, TERRACE);
  const count = Math.max(1, Math.min(TERRACE, Math.max(cells.length, Math.min(node.inside, TERRACE))));
  const c = comb(count);
  return { node, label: node.label, cells: cells.length ? cells : [node], comb: c, dx: 0, dy: 0, x: 0, y: 0 };
}

/** Packs sub-folder combs in two short rows, so a folder of folders still reads as one island. */
function packTerraces(terraces: HexTerrace[]): { terraces: HexTerrace[]; width: number; height: number } {
  const cols = terraces.length <= 1 ? 1 : terraces.length === 2 ? 2 : Math.min(3, terraces.length);
  const rowsN = Math.ceil(terraces.length / cols);
  const colW = Array.from({ length: cols }, (_, c) => Math.max(...terraces.filter((_, i) => i % cols === c).map((t) => t.comb.width)));
  const rowH = Array.from({ length: rowsN }, (_, r) => Math.max(...terraces.filter((_, i) => Math.floor(i / cols) === r).map((t) => t.comb.height)));
  const width = colW.reduce((a, b) => a + b, 0) + TERRACE_GAP * (cols - 1);
  const height = rowH.reduce((a, b) => a + b, 0) + TERRACE_GAP * (rowsN - 1);
  let y = -height / 2;
  const placed = terraces.map((t, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const x0 = -width / 2 + colW.slice(0, c).reduce((a, b) => a + b, 0) + TERRACE_GAP * c;
    const y0 = y + rowH.slice(0, r).reduce((a, b) => a + b, 0) + TERRACE_GAP * r;
    return { ...t, dx: x0 + colW[c] / 2, dy: y0 + rowH[r] / 2 };
  });
  return { terraces: placed, width, height };
}

/** An island of this level: a folder of folders keeps its children as terraces, instead of spilling them beside it. */
function island(tree: HexTree, node: HexNode, joined: string, crowded: boolean): HexBox {
  const kids = node.kind === 'part' ? childParts(tree, node.id) : [];
  if (kids.length === 0) return item(tree, node, joined, crowded);
  const packed = packTerraces(kids.map((k) => terraceOf(tree, k)));
  const label = node.label;
  const width = Math.max(packed.width + 2 * PIN.room, nameWidth(label) + STATE.part, 72) + 8;
  const height = packed.height * TILT + 34;
  const cells = packed.terraces.flatMap((t) => t.cells);
  return {
    node,
    hub: false,
    label,
    joined,
    piece: true,
    x: 0,
    y: 0,
    comb: { at: packed.terraces.flatMap((t) => t.comb.at.map(([x, y]) => [x + t.dx, y + t.dy] as [number, number])), width: packed.width, height: packed.height },
    cells,
    lines: [],
    box: { left: 0, top: 0, width, height },
    terraces: packed.terraces,
  };
}

function placeBlock(block: Block, node: HexNode): HexBox[] {
  const title: HexBox = { node, hub: true, label: node.label, joined: null, piece: false, x: 0, y: 0, comb: comb(1), cells: [], lines: [], box: { left: 0, top: 0, width: 300, height: 12 } };
  const placed = block.boxes.map((b) => {
    const [x, y] = onScreen(b.x, b.y / (TILT * COS));
    const terraces = b.terraces?.map((t) => {
      const [tx, ty] = onScreen(b.x + t.dx, (b.y + t.dy) / (TILT * COS));
      return { ...t, x: tx, y: ty };
    });
    return { ...b, x, y, terraces, box: { ...b.box, left: x - b.box.width / 2, top: y - b.box.height / 2 } };
  });
  const top = Math.min(...placed.map((b) => b.box.top)) - (node.kind === 'root' ? 28 : 40);
  return [{ ...title, y: top + 8, box: { ...title.box, left: -150, top } }, ...placed];
}

function levelList(tree: HexTree, focus: string): { node: HexNode; list: HexNode[] } | null {
  const node = tree.get(focus);
  if (!node) return null;
  const all = inside(tree, focus);
  const parts = all.filter((n) => n.kind !== 'file');
  const list = node.kind === 'root' && parts.length > 0 ? parts : all;
  return { node, list };
}

/** Files map of one level: one island per child, and a folder of folders keeps its parts as terraces on that island. */
export function layFilesLevel(tree: HexTree, focus: string, aspect = 2): HexBox[] {
  const level = levelList(tree, focus);
  if (!level) return [];
  const { node, list } = level;
  const crowded = list.length > 16;
  const others = list.map((n) => island(tree, n, focus, crowded));
  const block = others.length > 0 ? best(ways(others), aspect) : rows([{ ...item(tree, node, focus, false, []), hub: false, lines: [] }], 1);
  return placeBlock(block, node);
}

const WAYS = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] } as const;

/** The piece an arrow key leads to: the nearest one that lies more that way than aside. Without a start, the first one. */
export function nextPiece(boxes: readonly HexBox[], from: string | null, way: keyof typeof WAYS): string | null {
  const pieces = boxes.filter((b) => b.piece);
  const here = pieces.find((b) => b.node.id === from);
  if (!here) return [...pieces].sort((a, b) => a.y + a.x / 4 - b.y - b.x / 4)[0]?.node.id ?? null;
  const [wx, wy] = WAYS[way];
  let best: string | null = null;
  let near = Infinity;
  for (const b of pieces) {
    const [dx, dy] = [b.x - here.x, b.y - here.y];
    const along = dx * wx + dy * wy;
    const aside = Math.abs(dx * wy) + Math.abs(dy * wx);
    if (b === here || along <= 1 || aside > along * 2.2) continue;
    const cost = along + aside * 1.6;
    if (cost < near) [near, best] = [cost, b.node.id];
  }
  return best;
}

// ---- The land: each piece keeps a tight island of its own stones, with sea between islands --------------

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

const tileKey = (q: number, row: number) => `${q},${row}`;

/** The board tile nearest a screen point. */
function tileOf(x: number, y: number): [number, number] {
  const [u, v] = onBoard(x, y);
  const row = Math.round(v / ROW);
  return [Math.round(u / COLUMN - (row & 1) / 2), row];
}

const tileNeighbours = (q: number, row: number): Array<[number, number]> => {
  const o = row & 1;
  return [[q + o, row - 1], [q + 1, row], [q + o, row + 1], [q + o - 1, row + 1], [q - 1, row], [q + o - 1, row - 1]];
};

export function landOf(level: readonly HexBox[]): Piece[] {
  const boxes = level.filter((b) => b.piece);
  if (boxes.length === 0) return [];
  const claim = new Map<string, { at: number; dist: number }>();
  boxes.forEach((box, at) => {
    const keys = new Set<string>();
    for (const [x, y] of combSpots(box)) {
      const [q, row] = tileOf(x, y);
      keys.add(tileKey(q, row));
      for (const [nq, nr] of tileNeighbours(q, row)) keys.add(tileKey(nq, nr));
    }
    for (const key of keys) {
      const [q, row] = key.split(',').map(Number);
      const [x, y] = onScreen(...tileAt(q, row));
      const dist = Math.hypot(x - box.x, y - box.y);
      const prev = claim.get(key);
      if (!prev || dist < prev.dist) claim.set(key, { at, dist });
    }
  });
  const owner = new Map<string, number>();
  for (const [key, held] of claim) owner.set(key, held.at);
  // A folder of folders is one island: fill the floor between its terraces so the land does not break apart
  boxes.forEach((box, at) => {
    if (!box.terraces?.length) return;
    const [left, right] = [box.box.left + 6, box.box.left + box.box.width - 6];
    const [top, bottom] = [box.box.top + 4, box.box.top + box.box.height - 28];
    const [u0, v0] = onBoard(left, top);
    const [u1, v1] = onBoard(right, bottom);
    const minU = Math.min(u0, u1) - COLUMN;
    const maxU = Math.max(u0, u1) + COLUMN;
    const minV = Math.min(v0, v1) - ROW;
    const maxV = Math.max(v0, v1) + ROW;
    const r0 = Math.floor(minV / ROW) - 1;
    const r1 = Math.ceil(maxV / ROW) + 1;
    for (let row = r0; row <= r1; row++) {
      const q0 = Math.floor(minU / COLUMN - (row & 1) / 2) - 1;
      const q1 = Math.ceil(maxU / COLUMN) + 1;
      for (let q = q0; q <= q1; q++) {
        const key = tileKey(q, row);
        if (owner.has(key)) continue;
        const [x, y] = onScreen(...tileAt(q, row));
        if (x >= left && x <= right && y >= top && y <= bottom) owner.set(key, at);
      }
    }
  });
  const pieces: Piece[] = boxes.map((box) => ({ box, tiles: [], edges: [] }));
  for (const [key, at] of owner) {
    const [q, row] = key.split(',').map(Number);
    const [x, y] = onScreen(...tileAt(q, row));
    pieces[at].tiles.push([x, y]);
    tileNeighbours(q, row).forEach(([a, c], i) => {
      const other = owner.get(tileKey(a, c));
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

/** How many links there are with an end inside this. */
export function linksWithin(tree: HexTree, links: ReadonlyArray<readonly [string, string]>, id: string): number {
  if (id === ROOT) return links.length;
  const known = new Map<string, boolean>();
  const isIn = (file: string): boolean => {
    let answer = known.get(file);
    if (answer === undefined) known.set(file, (answer = pathTo(tree, fileId(file)).some((n) => n.id === id)));
    return answer;
  };
  return links.filter(([a, b]) => isIn(a) || isIn(b)).length;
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
    const clipped = rimClip(from, to);
    edges.push({ fromId: from.node.id, toId: to.node.id, weight, ...clipped });
  }
  return edges;
}

/** Where a curved import leaves one island and meets the other, through the sea between them. */
function rimClip(from: HexBox, to: HexBox): Pick<HexLinkEdge, 'x1' | 'y1' | 'x2' | 'y2' | 'cx' | 'cy'> {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;
  const pad = (b: HexBox) => Math.max(b.comb.width, b.comb.height) * 0.42 + HEX + 8;
  const x1 = from.x + ux * pad(from);
  const y1 = from.y + uy * pad(from) * TILT;
  const x2 = to.x - ux * pad(to);
  const y2 = to.y - uy * pad(to) * TILT;
  const bend = Math.min(28, Math.max(10, dist * 0.12));
  return {
    x1,
    y1,
    x2,
    y2,
    cx: (x1 + x2) / 2 - uy * bend,
    cy: (y1 + y2) / 2 + ux * bend,
  };
}

/** The strongest import relationships, at most one or two faint undercurrents on a quiet map. */
export function undercurrentLinks(edges: readonly HexLinkEdge[], most = 4): HexLinkEdge[] {
  return [...edges].sort((a, b) => b.weight - a.weight || a.fromId.localeCompare(b.fromId) || a.toId.localeCompare(b.toId)).slice(0, most);
}

export interface ChangeImpact {
  dependencies: string[];
  dependents: string[];
  indirect: string[];
}

/** Direct imports, 1-hop dependents, and the 2+ hop blast radius of changing `id`. Cycles do not loop. */
export function computeChangeImpact(
  links: ReadonlyArray<readonly [string, string] | HexLinkEdge>,
  id: string
): ChangeImpact {
  const outs = new Map<string, string[]>();
  const ins = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, from: string, to: string) => {
    const list = map.get(from);
    if (list) {
      if (!list.includes(to)) list.push(to);
    } else map.set(from, [to]);
  };
  for (const link of links) {
    const from = Array.isArray(link) ? link[0] : (link as HexLinkEdge).fromId;
    const to = Array.isArray(link) ? link[1] : (link as HexLinkEdge).toId;
    if (!from || !to || from === to) continue;
    add(outs, from, to);
    add(ins, to, from);
  }
  const dependencies = [...(outs.get(id) ?? [])];
  const dependents = [...(ins.get(id) ?? [])];
  const seen = new Set<string>([id, ...dependents]);
  const indirect: string[] = [];
  const todo = [...dependents];
  while (todo.length > 0) {
    const at = todo.pop()!;
    for (const next of ins.get(at) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      indirect.push(next);
      todo.push(next);
    }
  }
  return { dependencies, dependents, indirect };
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


