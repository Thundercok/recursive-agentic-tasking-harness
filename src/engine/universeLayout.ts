/** Projects as a universe: every project is a system of its own inside it, its chats planets, their smaller chats moons. */

import { chatMark, markWithInside, type ChatMark, type TreeItem } from './chatTree';

export interface UniverseRoom {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface UniversePlanet {
  item: TreeItem;
  mark: ChatMark;
  x: number;
  y: number;
  r: number;
  /** Which way its name goes. */
  side: 'left' | 'right';
  /** There is room for its name; without it the name shows when one points at it. */
  named: boolean;
  moons: Array<{ x: number; y: number; r: number; mark: ChatMark }>;
}

export interface UniverseSystem {
  item: TreeItem;
  mark: ChatMark;
  says: string;
  x: number;
  y: number;
  sunR: number;
  /** Half width of each orbit, inside out. */
  orbits: number[];
  planets: UniversePlanet[];
  /** Chats that have no planet of their own here. */
  more: number;
  labelY: number;
}

export interface UniverseLayout {
  edge: { cx: number; cy: number; rx: number; ry: number };
  systems: UniverseSystem[];
  /** The chats of Projects itself, on the edge of it all. */
  drifting: UniversePlanet[];
}

/** One looks at the orbits from the side: this much lower than wide. */
export const FLAT = 0.56;
const LABEL_H = 44;
const PLANETS = 8;
const FIRST_ORBIT = 3;
const PRESSING: ChatMark[] = ['waiting', 'running', 'failed', ''];

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const everyChat = (item: TreeItem): TreeItem[] => item.inside.flatMap((i) => [i, ...everyChat(i)]);

/** The same project always lies the same way. */
function turnOf(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return ((h >>> 0) / 0xffffffff) * Math.PI * 2;
}

export function systemSays(item: TreeItem): string {
  const inside = everyChat(item);
  const marks = [item, ...inside].map((i) => chatMark(i.node));
  const n = (mark: ChatMark) => marks.filter((m) => m === mark).length;
  if (n('waiting') > 0) return n('waiting') === 1 ? 'needs you' : `${n('waiting')} need you`;
  if (n('running') > 0) return `${n('running')} running`;
  return inside.length > 0 ? count(inside.length, 'chat') : 'no chats yet';
}

function planetAt(item: TreeItem, x: number, y: number, r: number, cx: number): UniversePlanet {
  const kids = everyChat(item).slice(0, 5);
  return {
    item,
    mark: markWithInside(item),
    x,
    y,
    r,
    side: x < cx ? 'left' : 'right',
    named: false,
    moons: kids.map((k, i) => {
      const a = turnOf(item.key) + (i * Math.PI * 2) / kids.length;
      return { x: x + Math.cos(a) * (r + 7), y: y + Math.sin(a) * (r + 7) * 0.7, r: Math.max(1.6, r * 0.26), mark: chatMark(k.node) };
    }),
  };
}

interface Body {
  w: number;
  h: number;
  x: number;
  y: number;
}

/** Moves the bodies apart inside an ellipse; false when they do not fit. */
function settle(bodies: Body[], rx: number, ry: number): boolean {
  for (let round = 0; round < 260; round++) {
    let worst = 0;
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i];
        const b = bodies[j];
        const w = a.w + b.w;
        const h = a.h + b.h;
        const dx = (b.x - a.x) / w;
        const dy = (b.y - a.y) / h;
        const d = Math.hypot(dx, dy) || 0.001;
        if (d >= 1) continue;
        worst = Math.max(worst, 1 - d);
        const push = (1 - d) / 2 / d;
        a.x -= dx * push * w;
        b.x += dx * push * w;
        a.y -= dy * push * h;
        b.y += dy * push * h;
      }
    }
    for (const b of bodies) {
      const roomX = Math.max(1, rx - b.w);
      const roomY = Math.max(1, ry - b.h);
      const out = Math.hypot(b.x / roomX, b.y / roomY);
      if (out > 1) {
        b.x /= out;
        b.y /= out;
      }
    }
    if (worst < 0.015) return bodies.every((b) => b.w <= rx && b.h <= ry);
  }
  return false;
}

export function computeUniverseLayout(root: TreeItem, width: number, height: number, room: UniverseRoom): UniverseLayout {
  const left = room.left + 14;
  const right = width - room.right - 14;
  const top = room.top + 52;
  const bottom = height - room.bottom - 14;
  const edge = {
    cx: (left + right) / 2,
    cy: (top + bottom) / 2,
    rx: Math.max(120, (right - left) / 2),
    ry: Math.max(90, (bottom - top) / 2),
  };
  const projects = root.inside.filter((i) => i.kind === 'project');
  const own = root.inside.filter((i) => i.kind === 'chat').slice(0, 10);

  // As large as they go without touching
  const weight = (i: TreeItem) => 0.7 + 0.3 * Math.min(1, i.inside.length / 6);
  const biggest = Math.min(300, edge.rx * 0.62, edge.ry / FLAT);
  let bodies: Body[] = [];
  for (let size = biggest; size > 26; size *= 0.94) {
    bodies = projects.map((p, i) => {
      const a = -0.5 + i * 2.39996;
      const far = projects.length === 1 ? 0 : Math.sqrt((i + 0.6) / projects.length) * 0.7;
      const w = size * weight(p);
      return { w: w + 10, h: w * FLAT + LABEL_H / 2 + 6, x: Math.cos(a) * far * edge.rx, y: Math.sin(a) * far * edge.ry };
    });
    if (settle(bodies, edge.rx * 0.95, edge.ry * 0.95)) break;
  }

  const systems = projects.map((item, i): UniverseSystem => {
    const b = bodies[i];
    const size = b.w - 10;
    const x = edge.cx + b.x;
    const y = edge.cy + b.y - LABEL_H / 2;
    const sunR = Math.max(9, size * 0.17);
    const shown = [...item.inside]
      .sort((p, q) => PRESSING.indexOf(markWithInside(p)) - PRESSING.indexOf(markWithInside(q)))
      .slice(0, PLANETS);
    const inner = shown.slice(0, FIRST_ORBIT);
    const outer = shown.slice(FIRST_ORBIT);
    const orbits = outer.length > 0 ? [size * 0.55, size * 0.94] : inner.length > 0 ? [size * 0.72] : [];
    const start = turnOf(item.key);
    const r = Math.max(3.6, Math.min(12, size * 0.052));
    const on = (list: TreeItem[], orbit: number, from: number) =>
      list.map((chat, k) => {
        const a = from + (k * Math.PI * 2) / list.length;
        const near = 1 + Math.sin(a) * 0.16; // nearer ones a little larger
        return planetAt(chat, x + Math.cos(a) * orbit, y + Math.sin(a) * orbit * FLAT, r * near, x);
      });
    return {
      item,
      mark: markWithInside(item),
      says: systemSays(item),
      x,
      y,
      sunR,
      orbits,
      planets: [...on(inner, orbits[0], start), ...on(outer, orbits[1], start + 0.7)],
      more: item.inside.length - shown.length,
      labelY: y + Math.max(sunR, (orbits.at(-1) ?? 0) * FLAT) + 24,
    };
  });

  const drifting = own.map((chat, i) => {
    // Along the upper left, where neither the message box nor the buttons are
    const a = Math.PI * (1.06 + (i * 0.34) / Math.max(1, own.length - 1 || 1));
    return planetAt(chat, edge.cx + Math.cos(a) * edge.rx, edge.cy + Math.sin(a) * edge.ry, 7, edge.cx + edge.rx * 2 * (Math.cos(a) < 0 ? -1 : 1));
  });
  nameWhereRoom(systems, drifting, width);
  return { edge, systems, drifting };
}

interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}

export const NAME_CHARS = 24;
const CHAR_W = 6.3;

export function nameBox(p: UniversePlanet, side = p.side): Box {
  const w = Math.min(NAME_CHARS, p.item.label.length) * CHAR_W;
  const from = p.r + 9;
  return { l: side === 'left' ? p.x - from - w : p.x + from, r: side === 'left' ? p.x - from : p.x + from + w, t: p.y - 13, b: p.y + 17 };
}

const over = (a: Box, b: Box) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

/** The pressing chats get their names first; a name that would lie on something else is left out. */
function nameWhereRoom(systems: readonly UniverseSystem[], drifting: readonly UniversePlanet[], width: number): void {
  const taken: Box[] = systems.flatMap((s) => {
    const w = (Math.min(34, s.item.label.length) * 8) / 2;
    return [
      { l: s.x - w, r: s.x + w, t: s.labelY - 15, b: s.labelY + 19 },
      { l: s.x - s.sunR, r: s.x + s.sunR, t: s.y - s.sunR, b: s.y + s.sunR },
    ];
  });
  const all = [...systems.flatMap((s) => s.planets), ...drifting];
  const body = (p: UniversePlanet): Box => ({ l: p.x - p.r, r: p.x + p.r, t: p.y - p.r, b: p.y + p.r });
  for (const p of [...all].sort((a, b) => PRESSING.indexOf(a.mark) - PRESSING.indexOf(b.mark))) {
    const sides = [p.side, p.side === 'left' ? 'right' : 'left'] as const;
    const free = (others: Box[]) =>
      sides.find((s) => {
        const box = nameBox(p, s);
        return box.l >= 6 && box.r <= width - 6 && !others.some((o) => over(box, o));
      });
    // What presses is always named, if need be across another planet
    const side = free([...taken, ...all.filter((o) => o !== p).map(body)]) ?? (p.mark ? free(taken) ?? p.side : undefined);
    if (!side) continue;
    p.side = side;
    p.named = true;
    taken.push(nameBox(p));
  }
}
