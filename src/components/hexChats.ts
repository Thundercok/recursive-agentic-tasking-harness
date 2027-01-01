import { barSpot, shortName, type Area, type ChatsOnMap, type SharedFile } from '../engine/hexChats';
import type { HexNode, HexTree } from '../engine/hexMap';

const NS = 'http://www.w3.org/2000/svg';
const el = (name: string, attrs: Record<string, string | number> = {}, text?: string): SVGElement => {
  const e = document.createElementNS(NS, name);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  if (text !== undefined) e.textContent = text;
  return e;
};
const tint = (n: number) => `var(--chat-${n})`;

/** What a staff between two chats stands for: the shared files of one part. */
export interface SharedSpot {
  boxId: string;
  files: SharedFile[];
  chats: string[];
}

interface Peg {
  x: number;
  y: number;
  chat?: HexNode;
  shared?: SharedSpot;
}

const HEAD = 7.5;
const STAFF = 30;

/** Colours the hexagons, and returns the layer with the bars and staffs. `cam` is in the page: text is measured in it. */
export function drawChats(cam: SVGElement, tree: HexTree, cells: readonly SVGElement[], plan: ChatsOnMap, tintCells = true): { layer: SVGElement; shared: SharedSpot[] } {
  const layer = el('g', { class: 'hex-chats' });
  cam.append(layer);
  const spot = (i: number) => {
    const [, x, y] = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(cells[i].getAttribute('transform') ?? '') ?? ['', '0', '0'];
    return { x: Number(x), y: Number(y) - 4 };
  };
  const boxOf = (i: number) => cells[i].closest<SVGElement>('[data-hex]')?.dataset.hex ?? '';

  for (const [i, colours] of plan.tints) {
    const cell = cells[i];
    const top = cell.querySelector<SVGElement>('.hex-top');
    if (!top) continue;
    const names = plan.chats.filter((c) => c.cells.has(i));
    cell.classList.add('hex-mine');
    cell.dataset.chats = names.map((c) => c.id).join(' ');
    const title = cell.querySelector('title');
    if (title) title.textContent = `${title.textContent} · ${names.map((c) => c.node.label).join(' + ')}`;
    if (!tintCells) continue;
    if (colours.length === 1) top.style.fill = tint(colours[0]);
    else {
      const id = `hex-shared-${i}`;
      const halves = el('linearGradient', { id });
      colours.forEach((c, k) => halves.append(el('stop', { offset: k / colours.length, style: `stop-color:${tint(c)}` }), el('stop', { offset: (k + 1) / colours.length, style: `stop-color:${tint(c)}` })));
      layer.append(halves);
      top.style.fill = `url(#${id})`;
    }
  }

  // Staffs first: the bars keep clear of them
  const pegs: Peg[] = [];
  const parts = new Map<string, SharedFile[]>();
  for (const s of plan.shared) parts.set(boxOf(s.cell), [...(parts.get(boxOf(s.cell)) ?? []), s]);
  for (const [boxId, files] of parts) {
    const top = files.map((f) => spot(f.cell)).sort((a, b) => a.y - b.y)[0];
    pegs.push({ ...top, shared: { boxId, files, chats: [...new Set(files.flatMap((f) => f.chats))] } });
  }
  cells.forEach((cell, i) => {
    const n = tree.get(cell.dataset.cell ?? '');
    if (n?.kind === 'chat' && n.status === 'needs_you') pegs.push({ ...spot(i), chat: n });
  });

  const area = (e: Element): Area => {
    const b = (e as SVGGraphicsElement).getBBox();
    return { x: b.x, y: b.y, r: b.x + b.width, b: b.y + b.height };
  };
  const text = [...cam.querySelectorAll('.hex-name, .hex-about, .hex-title')].map(area);
  const tiles = cells.map((_, i) => spot(i)).map(({ x, y }) => ({ x: x - 12, y: y - 9, r: x + 12, b: y + 12 }));
  const staffs: number[] = pegs.map((p) => p.x);
  for (const p of pegs) text.push({ x: p.x - 10, y: p.y - STAFF - HEAD - 3, r: p.x + 10, b: p.y });
  const all = [...text, ...tiles];
  const within = { x: Math.min(...all.map((a) => a.x)) - 40, y: Math.min(...text.map((a) => a.b)), r: Math.max(...all.map((a) => a.r)) + 90, b: Infinity };

  for (const chat of [...plan.chats].sort((a, b) => b.cells.size - a.cells.size)) {
    const groups = new Map<string, { files: number; at: Array<{ x: number; y: number }> }>();
    for (const [i, files] of chat.cells) {
      const g = groups.get(boxOf(i)) ?? { files: 0, at: [] };
      groups.set(boxOf(i), { files: g.files + files, at: [...g.at, spot(i)] });
    }
    const files = chat.node.changed ?? 0;
    const count = `${files} file${files === 1 ? '' : 's'}`;
    const label = el('text', { y: 4.3 }, shortName(chat.node.label));
    label.append(el('tspan', { class: 'hex-bar-count', dx: 6 }, count));
    const g = el('g', { class: 'hex-bar', 'data-chat-pin': chat.id, 'data-chats': chat.id, 'data-testid': `hex-bar-${chat.id}`, role: 'button', tabindex: 0, 'aria-label': `Open chat ${chat.node.label}, at work on ${count}` });
    layer.append(g);
    g.append(label);
    const width = (label as SVGTextContentElement).getComputedTextLength() + 31;
    const found = barSpot([...groups.values()].sort((a, b) => b.files - a.files).map((v) => v.at), width, { text, tiles, staffs }, within);
    if (!found) {
      g.remove();
      continue;
    }
    const { x, y, foot } = found;
    text.push(found.area);
    staffs.push(foot.x);
    label.setAttribute('transform', `translate(${x + 20} ${y})`);
    g.prepend(
      el('line', { x1: foot.x, y1: foot.y, x2: foot.x, y2: y + 11, style: `stroke:${tint(chat.tint)}` }),
      el('rect', { x, y: y - 11, width, height: 22, rx: 5 }),
      el('circle', { cx: x + 11, cy: y, r: 3.6, style: `fill:${tint(chat.tint)}` })
    );
    g.append(el('title', {}, chat.node.label));
  }

  const shared: SharedSpot[] = [];
  for (const p of pegs) {
    const g = el('g', { class: 'hex-peg', transform: `translate(${p.x} ${p.y})`, role: 'button', tabindex: 0 });
    g.append(el('ellipse', { rx: 4.4, ry: 2.1 }), el('line', { y2: HEAD - STAFF }));
    if (p.chat) {
      g.dataset.chatPin = p.chat.id.slice('chat:'.length);
      g.setAttribute('aria-label', `${p.chat.label} waits for your answer`);
      g.append(el('circle', { cy: -STAFF, r: HEAD, class: 'hex-peg-asks' }), el('text', { y: 4 - STAFF }, '?'));
    } else if (p.shared) {
      g.dataset.shared = String(shared.push(p.shared) - 1);
      g.dataset.chats = p.shared.chats.join(' ');
      g.setAttribute('aria-label', `${p.shared.chats.length} chats change ${p.shared.files.map((f) => f.path).join(', ')}`);
      // A chat that is not at work has no colour of its own
      const [a, b] = p.shared.chats.map((id) => plan.chats.find((c) => c.id === id)).map((c) => (c ? tint(c.tint) : 'var(--muted)'));
      for (const [colour, sweep] of [[a, 0], [b, 1]]) {
        g.append(el('path', { d: `M0 ${-STAFF - HEAD}A${HEAD} ${HEAD} 0 0 ${sweep} 0 ${HEAD - STAFF}Z`, style: `fill:${colour}` }));
      }
    }
    g.append(el('circle', { cy: -STAFF, r: HEAD + 0.8, class: 'hex-peg-rim' }), el('rect', { x: -11, y: -STAFF - 12, width: 22, height: STAFF + 14, fill: 'transparent' }));
    layer.append(g);
  }
  return { layer, shared };
}

/** Leaves only these chats in full colour; null for all. */
export function pickChats(cam: SVGElement, ids: readonly string[] | null, onlyShared = false): void {
  cam.classList.toggle('hex-picked', ids !== null);
  cam.querySelectorAll<SVGElement>('.hex-mine, .hex-bar, .hex-peg').forEach((e) => {
    const own = e.dataset.chats?.split(' ') ?? [];
    e.classList.toggle('hex-on', ids !== null && own.some((id) => ids.includes(id)) && !(onlyShared && e.classList.contains('hex-mine') && own.length < 2));
  });
}
