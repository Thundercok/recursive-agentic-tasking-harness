/**
 * Who works where on the map: every hexagon a running chat changes takes the colour of that chat, one bar gives its name,
 * and a staff stands only where the user is needed: a chat asks, or two chats change the same file.
 */
import { pathTo, type HexNode, type HexTree } from './hexMap';

export const TINTS = 6; // --chat-1 … --chat-6 in index.css

/** Chats whose changes are not finished: two of them on one file are in each other's way. */
const OPEN = new Set<HexNode['status']>(['running', 'queued', 'needs_you', 'red']);

export interface ChatOnMap {
  id: string;
  node: HexNode;
  tint: number;
  /** Places in the list of hexagons that was given, with how many of its files each stands for. */
  cells: Map<number, number>;
}

export interface SharedFile {
  path: string;
  chats: string[];
  cell: number;
}

export interface ChatsOnMap {
  chats: ChatOnMap[];
  /** The colours of a hexagon, one for each chat that changes something in it. */
  tints: Map<number, number[]>;
  shared: SharedFile[];
}

/** Files that lie in one pile ("+86 files") are spread over its hexagons, a file always on the same one. */
const spread = (path: string, count: number): number => {
  let sum = 0;
  for (let i = 0; i < path.length; i++) sum = (sum * 31 + path.charCodeAt(i)) >>> 0;
  return sum % count;
};

/** A chat keeps its colour while the page is open, also when the ones beside it end. */
export function createTints(): (ids: readonly string[]) => Map<string, number> {
  const kept = new Map<string, number>();
  return (ids) => {
    for (const id of kept.keys()) if (!ids.includes(id) && kept.size > TINTS) kept.delete(id);
    for (const id of ids) {
      if (kept.has(id)) continue;
      const used = new Set(ids.map((i) => kept.get(i)));
      const free = Array.from({ length: TINTS }, (_, i) => i + 1).find((t) => !used.has(t));
      kept.set(id, free ?? 1 + spread(id, TINTS));
    }
    return new Map(ids.map((id) => [id, kept.get(id)!]));
  };
}

/** `cells`: the node ids of the hexagons as they are drawn, one after the other. */
export function chatsOnMap(tree: HexTree, cells: readonly string[], tintsOf: ReturnType<typeof createTints>): ChatsOnMap {
  const at = new Map<string, number[]>();
  cells.forEach((id, i) => at.set(id, [...(at.get(id) ?? []), i]));
  const place = (nodeId: string): number | undefined => {
    for (const n of pathTo(tree, nodeId).reverse()) {
      const here = at.get(n.id);
      if (here) return here[spread(nodeId, here.length)];
    }
    return undefined;
  };

  const open = [...tree.values()].filter((n) => n.kind === 'chat' && OPEN.has(n.status) && n.touchedTargets?.some((t) => t.startsWith('file:')));
  open.sort((a, b) => a.id.localeCompare(b.id));
  const running = open.filter((n) => n.status === 'running');
  const tint = tintsOf(running.map((n) => n.id));
  const chats: ChatOnMap[] = [];
  const tints = new Map<number, number[]>();
  const who = new Map<string, string[]>();
  for (const node of open)
    for (const t of node.touchedTargets ?? []) if (t.startsWith('file:')) who.set(t, [...(who.get(t) ?? []), node.id.slice('chat:'.length)]);
  for (const node of running) {
    const chat: ChatOnMap = { id: node.id.slice('chat:'.length), node, tint: tint.get(node.id)!, cells: new Map() };
    const paint = (cell: number, files: number) => {
      chat.cells.set(cell, (chat.cells.get(cell) ?? 0) + files);
      const all = tints.get(cell) ?? [];
      if (!all.includes(chat.tint)) tints.set(cell, [...all, chat.tint]);
    };
    for (const target of node.touchedTargets ?? []) {
      if (!target.startsWith('file:')) continue;
      const cell = place(target);
      if (cell !== undefined) paint(cell, 1);
    }
    const own = at.get(node.id)?.[0];
    if (own !== undefined) paint(own, 0); // its own hexagon, where it has one
    if (chat.cells.size > 0) chats.push(chat);
  }

  const shared: SharedFile[] = [];
  for (const [target, ids] of who) {
    const cell = ids.length > 1 ? place(target) : undefined;
    if (cell !== undefined) shared.push({ path: target.slice('file:'.length), chats: ids, cell });
  }
  shared.sort((a, b) => a.path.localeCompare(b.path));
  return { chats, tints, shared };
}

export interface Area {
  x: number;
  y: number;
  r: number;
  b: number;
}

const over = (a: Area, b: Area): number => Math.max(0, Math.min(a.r, b.r) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.y, b.y));

export interface BarSpot {
  /** Left end and middle of the bar. */
  x: number;
  y: number;
  /** The hexagon it stands over. */
  foot: { x: number; y: number };
  area: Area;
}

/**
 * Where a name bar can be read: over one of the chat's own hexagons, clear of names, tiles, staffs and other bars. `groups`
 * holds the chat's hexagons by part, the part it changes most first.
 */
export function barSpot(
  groups: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
  width: number,
  busy: { text: readonly Area[]; tiles: readonly Area[]; staffs: readonly number[] },
  within: Area
): BarSpot | null {
  let best: { cost: number; spot: BarSpot } | null = null;
  groups.slice(0, 2).forEach((group, rank) => {
    for (const foot of group)
      for (const up of [28, 38, 50, 62, 76, 92, 110])
        for (const side of [0, 0.5, 1]) {
          const [x, y] = [foot.x - 10 - (width - 20) * side, foot.y - up];
          const area = { x: x - 3, y: y - 13, r: x + width + 3, b: y + 13 };
          let cost = rank * 260 + up * 1.5 + (side === 0.5 ? 0 : 12);
          for (const t of busy.text) cost += over(area, t) * 3;
          for (const t of busy.tiles) cost += over(area, t) * 1.1;
          for (const s of busy.staffs) cost += (Math.abs(s - foot.x) < 16 ? 900 : 0) + (s > area.x && s < area.r ? 500 : 0);
          if (area.x < within.x || area.r > within.r || area.y < within.y) cost += 1e5;
          if (!best || cost < best.cost) best = { cost, spot: { x, y, foot, area } };
        }
  });
  return (best as { spot: BarSpot } | null)?.spot ?? null;
}

/** The first words of a chat's name; a word is not cut in two. */
export function shortName(name: string, most = 24): string {
  if (name.length <= most) return name;
  const space = name.lastIndexOf(' ', most); // a word that just fits stays whole
  return `${name.slice(0, space > most / 3 ? space : most - 1).trimEnd()}…`;
}
