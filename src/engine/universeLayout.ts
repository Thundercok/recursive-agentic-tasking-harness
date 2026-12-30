/**
 * Projects as one solar system, by the same rule as a project: what holds the others is the sun. Every project is a planet on
 * an orbit of its own, with a ring that has a piece for each of its chats. The chats of Projects itself go around furthest out.
 */

import { sunPlace, wrapStats } from './chatOrbitLayout';
import { chatMark, markWithInside, type ChatMark, type TreeItem } from './chatTree';

export interface UniverseRoom {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface UniverseBody {
  item: TreeItem;
  mark: ChatMark;
  says: string;
  x: number;
  y: number;
  r: number;
}

export interface UniversePlanet extends UniverseBody {
  /** One piece of its ring for each chat, those that press first. */
  ring: Array<'ok' | 'bad' | 'now'>;
}

export interface UniverseLayout {
  sun: { cx: number; cy: number; r: number; edgeX: number };
  /** What is written on the sun below its name. */
  says: string[];
  /** The orbits, the nearest first. */
  arcs: number[];
  planets: UniversePlanet[];
  /** The chats of Projects itself. */
  own: UniverseBody[];
}

const RING = 8;
const PRESSING: ChatMark[] = ['waiting', 'running', 'failed', ''];
const PIECE: Record<ChatMark, 'ok' | 'bad' | 'now'> = { waiting: 'now', running: 'now', failed: 'bad', '': 'ok' };
/** Where on its orbit a planet is, from the top to the bottom: neighbours never side by side. */
const TURNS = [0.36, 0.7, 0.24, 0.58, 0.82, 0.42];

export const NAME_CHARS = 26;
/** Half the width a planet needs for its name, and what is below it. */
export const NAME = { half: 88, below: 46 };
const OWN = 170;

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const everyChat = (item: TreeItem): TreeItem[] => item.inside.flatMap((i) => [i, ...everyChat(i)]);
export const pressingFirst = (items: readonly TreeItem[]): TreeItem[] => [...items].sort((a, b) => PRESSING.indexOf(markWithInside(a)) - PRESSING.indexOf(markWithInside(b)));

export function systemSays(item: TreeItem): string {
  const inside = everyChat(item);
  const marks = [item, ...inside].map((i) => chatMark(i.node));
  const n = (mark: ChatMark) => marks.filter((m) => m === mark).length;
  if (n('waiting') > 0) return n('waiting') === 1 ? 'needs you' : `${n('waiting')} need you`;
  if (n('running') > 0) return `${n('running')} running`;
  return inside.length > 0 ? count(inside.length, 'chat') : 'no chats yet';
}

export function computeUniverseLayout(root: TreeItem, width: number, height: number, room: UniverseRoom): UniverseLayout {
  const top = room.top + 14;
  const bottom = height - room.bottom - 10;
  const sun = sunPlace(width, height, room.right, (top + bottom) / 2);
  const projects = root.inside.filter((i) => i.kind === 'project');
  const chats = root.inside.filter((i) => i.kind === 'chat').slice(0, 8);
  const left = room.left + 4 + (chats.length > 0 && width > 700 ? OWN : 0);
  const orbitX = (radius: number, y: number) => sun.cx - Math.sqrt(Math.max(0, radius ** 2 - (y - sun.cy) ** 2));

  // One project on each orbit as long as there is width for their names, then two, three, ...
  const place = (scale: number, each: number) => {
    const radii = projects.map((p) => Math.min(46, 24 + Math.sqrt(everyChat(p).length) * 6) * scale);
    const orbits = Math.ceil(projects.length / each);
    const wide = (sun.edgeX - 24 - left) / orbits;
    const half = Math.max(NAME.half * Math.min(1, scale + 0.15), ...radii.map((r) => r * 1.75));
    if (each < projects.length && half * 2 + 8 > wide) return null;
    const arcs = Array.from({ length: orbits }, (_, k) => sun.r + 24 + wide * (k + 0.5));
    const spots = projects.map((_, i) => {
      const [arc, row] = [i % orbits, Math.floor(i / orbits)];
      const rows = Math.floor((projects.length - 1 - arc) / orbits) + 1;
      const [from, to] = [top + radii[i] * 1.3, bottom - radii[i] - NAME.below];
      const part = projects.length === 1 ? 0.5 : rows === 1 ? TURNS[arc % TURNS.length] : (row + (arc % 2 ? 0.72 : 0.28)) / rows;
      const y = from + (to - from) * part;
      return { x: orbitX(arcs[arc], y), y };
    });
    const box = spots.map(({ x, y }, i) => ({ l: x - half, r: x + half, t: y - radii[i] * 1.3, b: y + radii[i] + NAME.below }));
    const bad = box.some((a, i) => a.l < left - 4 || a.t < top - 2 || a.b > bottom + 2 || box.slice(i + 1).some((b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b));
    return bad ? null : { spots, radii, arcs };
  };
  let found: ReturnType<typeof place> = null;
  for (let scale = 1; !found && scale > 0.2; scale -= 0.05) for (let each = 1; !found && each <= Math.max(1, projects.length); each++) found = place(scale, each);
  // More of them than a small window has room for: in rows, as small as they can be read
  found ??= {
    spots: projects.map((_, i) => ({ x: left + 30 + ((sun.edgeX - left - 90) * ((i % 5) + 0.5)) / 5, y: top + 24 + ((bottom - top - 60) * Math.floor(i / 5)) / Math.max(1, Math.ceil(projects.length / 5)) })),
    radii: projects.map(() => 9),
    arcs: [],
  };

  const planets = projects.map((item, i): UniversePlanet => {
    const ring = pressingFirst(item.inside).slice(0, RING).map((c) => PIECE[markWithInside(c)]);
    return { item, mark: markWithInside(item), says: systemSays(item), ...found.spots[i], r: found.radii[i], ring: ring.length > 0 ? ring : ['ok'] };
  });

  const arcs = [...found.arcs];
  const far = sun.cx - (room.left + 26);
  const own = chats.map((item, i): UniverseBody => {
    const y = top + 50 + ((bottom - top - 100) * (i + 0.5)) / chats.length;
    return { item, mark: markWithInside(item), says: systemSays(item), x: Math.max(room.left + 16, orbitX(far, y)), y, r: 8 };
  });
  if (own.length > 0) arcs.push(far);

  const all = everyChat(root);
  const n = (mark: ChatMark) => all.filter((i) => chatMark(i.node) === mark).length;
  const says = wrapStats(
    [
      count(projects.length, 'project'),
      count(all.filter((i) => i.kind === 'chat').length, 'chat'),
      ...(n('running') ? [`${n('running')} running`] : []),
      ...(n('waiting') ? [n('waiting') === 1 ? '1 needs you' : `${n('waiting')} need you`] : []),
    ],
    Math.floor((width - room.right - 48 - sun.edgeX) / 6.1)
  );
  return { sun, says, arcs, planets, own };
}
