/**
 * The project as hexagons inside hexagons: the project holds its parts, a part its files, a file its classes, and every one
 * of them the chats about it, which hold their own chats. One rule draws every level, so going into a hexagon shows the
 * same kind of map again.
 */
import type { WorkNode } from './workGraph';

export type HexKind = 'root' | 'part' | 'file' | 'code' | 'chat';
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
    if (p.id) tree.set(partId(p.id), { id: partId(p.id), parent: p.parent ? partId(p.parent) : ROOT, kind: 'part', label: p.label, about: p.about, at: p.last.at, inside: 0 });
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
    for (const f of node.files) {
      const home = partOfFile.get(f.path) ?? byFolder(f.path);
      if (home) votes.set(home, (votes.get(home) ?? 0) + 1);
    }
    const most = [...votes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
    const from = sentFrom[node.id];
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
  const order = { chat: 0, part: 1, root: 1, file: 2, code: 2 };
  const out = [...tree.values()].filter((n) => n.parent === id);
  const code = out.length > 0 && out.every((n) => n.kind === 'code'); // the order they are written in
  return code ? out : out.sort((a, b) => order[a.kind] - order[b.kind] || b.at - a.at || a.id.localeCompare(b.id));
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

export const HEX = 11;
const S3 = Math.sqrt(3);
const SHOWN = 19; // hexagons drawn for one thing: a full comb

export interface HexBox {
  node: HexNode;
  /** The one gone into, or a folder of folders drawn open beside it. */
  hub: boolean;
  /** The hub it is joined to. */
  joined: string | null;
  /** Which side of the hub it is on; its text stands on the far side of its comb. */
  side: -1 | 0 | 1;
  /** Middle of the comb on the board, and below it where that is seen. */
  u: number;
  v: number;
  x: number;
  y: number;
  /** Where the text begins (right side) or ends (left side). */
  textX: number;
  textHeight: number;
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

const TURN = (9 * Math.PI) / 180;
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

/** Puts a level that was laid out flat onto the board: its rows and columns follow the board's own directions. */
function place(boxes: HexBox[]): HexBox[] {
  return boxes.map((b) => {
    const [u, v] = [b.x, b.y / (TILT * COS)];
    const [x, y] = onScreen(u, v);
    const [dx, dy] = [x - b.x, y - b.y];
    return { ...b, u, v, x, y, textX: b.textX + dx, box: { ...b.box, left: b.box.left + dx, top: b.box.top + dy } };
  });
}

const TEXT = 214;

/** One column beside a hub, bent a little around it: combs near the hub, their names in line behind them. */
function column(tree: HexTree, list: readonly HexNode[], hub: string, side: -1 | 1, from: number): HexBox[] {
  if (list.length === 0) return [];
  const crowded = list.length > 9;
  const rows = list.map((node) => {
    const cells = inside(tree, node.id).slice(0, SHOWN);
    const c = comb(Math.max(1, cells.length || Math.min(SHOWN, node.inside)));
    const lines = shortLines(node.about, crowded ? 34 : 31, crowded ? 1 : 2);
    const textHeight = 19 + lines.length * 17;
    return { node, cells, comb: c, lines, textHeight, height: Math.max(c.height, textHeight) + (crowded ? 9 : 20) };
  });
  const total = rows.reduce((sum, r) => sum + r.height, 0);
  const widest = Math.max(...rows.map((r) => r.comb.width));
  let y = -total / 2;
  return rows.map((r) => {
    const middle = y + r.height / 2;
    y += r.height;
    const bend = middle / (total / 2);
    const x = side * (from - 26 * bend * bend);
    const textX = x + side * (widest / 2 + 16);
    const [a, b] = [x - side * (r.comb.width / 2 + 8), textX + side * TEXT];
    return { ...r, u: 0, v: 0, hub: false, joined: hub, side, x, y: middle, textX, box: { left: Math.min(a, b), top: middle - r.height / 2 + 2, width: Math.abs(a - b), height: r.height - 4 } };
  });
}

const hubBox = (node: HexNode, joined: string | null, x: number, cells: HexNode[], lines: string[], width: number, height: number): HexBox => {
  const c = comb(Math.max(1, joined ? cells.length : 1));
  return { node, u: 0, v: 0, hub: true, joined, side: 0, x, y: 0, textX: x, textHeight: 0, cells, lines, comb: c, box: { left: x - width / 2, top: joined ? -22 : -36, width, height } };
};

/** One level: what was gone into in the middle, and what is inside it on both sides. */
export function layLevel(tree: HexTree, focus: string): HexBox[] {
  const node = tree.get(focus);
  if (!node) return [];
  const all = inside(tree, focus);
  const open = all.find((n) => opened(tree, n));
  if (open) {
    // Files beside whole parts would drown them; they are in the middle hexagon
    const own = inside(tree, open.id);
    const files = own.filter((n) => n.kind === 'file').slice(0, SHOWN);
    return place([
      hubBox(node, null, 0, all, [], 150, 130),
      hubBox(open, focus, -236, files, shortLines(open.about, 22, 2), 140, 96),
      ...column(tree, own.filter((n) => n.kind !== 'file'), open.id, -1, 376),
      ...column(tree, all.filter((n) => n !== open && n.kind !== 'file'), focus, 1, 182),
    ]);
  }
  const parts = all.filter((n) => n.kind !== 'file');
  const list = node.kind === 'root' && parts.length > 0 ? parts : all.slice(0, 40);
  const sides: [HexNode[], HexNode[]] = [[], []];
  const filled = [0, 0];
  for (const n of list) {
    const at = filled[1] <= filled[0] ? 1 : 0;
    sides[at].push(n);
    filled[at] += Math.max(comb(Math.max(1, Math.min(SHOWN, n.inside))).height, 53) + 20;
  }
  return place([hubBox(node, null, 0, all, [], 150, 130), ...column(tree, sides[0], focus, -1, 190), ...column(tree, sides[1], focus, 1, 190)]);
}
