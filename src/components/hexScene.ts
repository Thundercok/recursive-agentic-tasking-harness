import { HEX, ROOT, TILE, around, atWork, comb, cut, isWorking, landOf, layLevel, onBoard, onScreen, pathTo, snap, type HexBox, type HexNode, type HexTree } from '../engine/hexMap';
import { formatShortAge } from '../engine/workGraph';

const NS = 'http://www.w3.org/2000/svg';
type Attrs = Record<string, string | number>;

export interface SceneCalls {
  /** Went into something, or out of it; also called once at the start. */
  onFocus: (node: HexNode) => void;
  /** A click on a thing with nothing inside. */
  onPick: (node: HexNode) => void;
}

export interface Room {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const el = (name: string, attrs: Attrs = {}, text?: string): SVGElement => {
  const e = document.createElementNS(NS, name);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  if (text !== undefined) e.textContent = text;
  return e;
};
const corners = (r: number) => Array.from({ length: 6 }, (_, i) => [r * Math.cos(-Math.PI / 2 + (i * Math.PI) / 3), r * Math.sin(-Math.PI / 2 + (i * Math.PI) / 3)]);

const at1 = (v: number) => v.toFixed(1);
/** A six-sided tile lying on the board, around 0 0. */
const lying = (r: number) => corners(r).map(([u, v]) => onScreen(u, v));
const outline = (pts: number[][], dx = 0, dy = 0) => `M${pts.map(([x, y]) => `${at1(x + dx)} ${at1(y + dy)}`).join('L')}Z`;

const THICK = 7;

/** A flat stone on the board: its top, and the sides one sees. The light comes from the left, for everything. */
function stone(r: number, high: number, color: string): SVGElement[] {
  const c = lying(r);
  const parts: SVGElement[] = [];
  c.forEach(([x1, y1], i) => {
    const [x2, y2] = c[(i + 1) % 6];
    if (x2 >= x1) return; // turned away
    const lit = Math.max(0, Math.min(1, 0.5 + (y1 - y2) / (x1 - x2) / -1.6));
    parts.push(el('path', { d: `M${at1(x1)} ${at1(y1 - high)}L${at1(x2)} ${at1(y2 - high)}V${at1(y2)}L${at1(x1)} ${at1(y1)}Z`, style: `fill:color-mix(in srgb, ${color} ${Math.round(46 + 26 * lit)}%, #000)` }));
  });
  parts.push(el('path', { d: outline(c, 0, -high), class: 'hex-top', style: `fill:${color}` }));
  return parts;
}

/** How warm a thing still is from its last change: 1 in the first hours, then less by the day. */
export const warmth = (at: number, now = Date.now() / 1000): number => {
  const h = (now - at) / 3600;
  return h < 3 ? 1 : h < 24 ? 0.62 : h < 72 ? 0.36 : 0.2;
};

export function stateOf(n: HexNode): string {
  if (n.kind === 'part') return n.at === 0 ? '' : formatShortAge((Date.now() / 1000 - n.at) / 60);
  if (n.kind !== 'chat') return '';
  if (n.pastKey) return formatShortAge((Date.now() / 1000 - n.at) / 60);
  switch (n.status) {
    case 'running':
      return `round ${n.round ?? 1}`;
    case 'needs_you':
      return 'asks you';
    case 'red':
      return 'failed';
    case 'queued':
      return 'waiting';
    case 'pinned':
      return 'note';
    default:
      return 'done';
  }
}

function unitStone(): SVGElement {
  const unit = el('g', { class: 'hex-unit' });
  unit.append(...stone(5, 4, 'var(--ink)'));
  return unit;
}

function paint(n: HexNode): [fill: string, opacity: number] {
  if (n.kind !== 'chat') return ['var(--accent)', warmth(n.at)];
  if (n.pastKey) return ['var(--ink-secondary)', 0.42];
  switch (n.status) {
    case 'running':
      return ['var(--ink)', 0.95];
    case 'needs_you':
      return ['var(--accent)', 1];
    case 'red':
      return ['var(--danger)', 0.9];
    case 'proven':
    case 'done':
      return ['var(--ok)', 0.9];
    default:
      return ['var(--ink-secondary)', 0.6];
  }
}

/** Draws the map into an <svg> and moves through it. React only hands it the tree and hears where it is. */
export class HexScene {
  focus = ROOT;
  private picked: string | null = null;
  private tree: HexTree = new Map();
  private boxes: HexBox[] = [];
  private view = { x: 0, y: 0, k: 1 };
  private fitted = 1;
  private size = 1;
  private moved = false; // the user panned or zoomed: leave the view alone
  private busy = false;
  private quietUntil = 0;
  private frame = 0;
  private units: Array<{ unit: SVGElement; path: SVGPathElement; from: number }> = [];
  private cam = el('g');
  private drag: { x: number; y: number; far: number } | null = null;
  private readonly calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  private readonly off: Array<() => void> = [];

  constructor(private svg: SVGSVGElement, private calls: SceneCalls, private room: Room) {
    svg.append(this.cam);
    const on = <K extends keyof SVGElementEventMap>(type: K, fn: (e: SVGElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      svg.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => svg.removeEventListener(type, fn as EventListener, opts));
    };
    on('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      this.drag = { x: e.clientX, y: e.clientY, far: 0 };
      svg.setPointerCapture(e.pointerId);
    });
    on('pointermove', (e) => {
      const d = this.drag;
      if (!d) return this.light(this.idAt(e));
      const [dx, dy] = [e.clientX - d.x, e.clientY - d.y];
      d.far += Math.abs(dx) + Math.abs(dy);
      if (d.far < 5) return;
      this.moved = true;
      this.view.x += dx;
      this.view.y += dy;
      [d.x, d.y] = [e.clientX, e.clientY];
      this.place();
    });
    on('pointerup', (e) => {
      const d = this.drag;
      this.drag = null;
      if (!d || d.far >= 5) return;
      const id = this.idAt(e);
      if (id) this.click(id);
    });
    on('pointercancel', () => (this.drag = null));
    on('pointerleave', () => this.light(null));
    on('wheel', (e) => this.wheel(e), { passive: false });
    const key = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (e.key !== 'Escape' || e.defaultPrevented || !svg.isConnected || svg.getClientRects().length === 0 || t?.closest('input, textarea, [contenteditable], [role="dialog"], [role="menu"]')) return;
      if (this.up()) e.preventDefault();
    };
    window.addEventListener('keydown', key);
    this.off.push(() => window.removeEventListener('keydown', key));
    const size = new ResizeObserver(() => this.fit());
    size.observe(svg);
    this.off.push(() => size.disconnect());
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.off.forEach((f) => f());
    this.svg.querySelectorAll(':scope > g').forEach((g) => g.remove()); // not the <defs>: the light is in there
  }

  setRoom(room: Room): void {
    if (JSON.stringify(room) === JSON.stringify(this.room)) return;
    this.room = room;
    if (!this.moved) this.fit();
  }

  update(tree: HexTree): void {
    const first = this.tree.size === 0;
    this.tree = tree;
    const gone = !tree.has(this.focus);
    if (gone) this.focus = ROOT;
    if (this.busy) return; // drawn when the way in has ended
    const before = this.boxes.length;
    this.draw();
    if (first || gone || (!this.moved && before !== this.boxes.length)) this.fit();
    const node = tree.get(this.focus);
    if (node && (first || gone)) this.calls.onFocus(node);
  }

  /** Marks a chat that was picked elsewhere, on the level it is on. */
  reveal(id: string): void {
    const n = this.tree.get(id);
    if (!n || id === this.focus || (this.picked === id && this.boxes.some((b) => b.node.id === id))) return;
    this.picked = id;
    if (n.parent && !this.boxes.some((b) => b.node.id === id)) void this.go(n.parent, id);
    else this.draw();
  }

  up(): boolean {
    const parent = this.tree.get(this.focus)?.parent;
    if (this.picked) {
      this.picked = null;
      this.draw();
      const here = this.tree.get(this.focus);
      if (here) this.calls.onFocus(here);
      return true;
    }
    if (!parent) return false;
    void this.go(parent);
    return true;
  }

  private click(id: string): void {
    const n = this.tree.get(id);
    if (!n) return;
    if (id !== this.focus && n.inside > 0) void this.go(id);
    else {
      this.picked = id === this.focus ? null : id;
      this.draw();
      this.calls.onPick(n);
    }
  }

  private idAt(e: { clientX: number; clientY: number }): string | null {
    return document.elementFromPoint(e.clientX, e.clientY)?.closest<SVGElement>('[data-hex]')?.dataset.hex ?? null;
  }

  private light(id: string | null): void {
    this.cam.querySelectorAll('.lit').forEach((e) => (e as SVGElement).dataset.hex !== id && e.classList.remove('lit'));
    if (id) this.cam.querySelectorAll(`[data-hex="${CSS.escape(id)}"]`).forEach((e) => e.classList.add('lit'));
    this.svg.style.cursor = id ? 'pointer' : 'grab';
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    e.stopPropagation();
    const now = performance.now();
    // The wheel of a trackpad runs on after a level was entered; it must not fall through the next one as well
    if (this.busy || now < this.quietUntil) {
      this.quietUntil = Math.max(this.quietUntil, now + 160);
      return;
    }
    const r = this.svg.getBoundingClientRect();
    const [px, py] = [e.clientX - r.left, e.clientY - r.top];
    const k = Math.min(this.fitted * 2.4, Math.max(this.fitted * 0.5, this.view.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022))));
    this.view = { x: px - ((px - this.view.x) * k) / this.view.k, y: py - ((py - this.view.y) * k) / this.view.k, k };
    this.moved = true;
    this.place();
    const id = this.idAt(e);
    if (k > this.fitted * 1.9 && id && id !== this.focus && (this.tree.get(id)?.inside ?? 0) > 0) void this.go(id);
    else if (k < this.fitted * 0.62) {
      const parent = this.tree.get(this.focus)?.parent;
      if (parent) void this.go(parent);
      else this.fit();
    }
  }

  private place(): void {
    this.cam.setAttribute('transform', `translate(${this.view.x} ${this.view.y}) scale(${this.view.k})`);
  }

  fit(): void {
    const { width, height } = this.svg.getBoundingClientRect();
    if (!width || this.boxes.length === 0) return;
    const l = Math.min(...this.boxes.map((b) => b.box.left)) - 44;
    const t = Math.min(...this.boxes.map((b) => b.box.top)) - 10;
    const w = Math.max(...this.boxes.map((b) => b.box.left + b.box.width)) + 44 - l;
    const h = Math.max(...this.boxes.map((b) => b.box.top + b.box.height)) + 44 - t;
    const { left, top, right, bottom } = this.room;
    const [rw, rh] = [Math.max(200, width - left - right), Math.max(160, height - top - bottom)];
    // The size the project itself has here is the size on every level, unless one is too large for it
    const room = Math.min(1.25, rw / w, rh / h);
    if (this.focus === ROOT) this.size = room;
    const k = Math.min(this.size, room);
    this.fitted = k;
    this.moved = false;
    this.view = { k, x: left + rw / 2 - k * (l + w / 2), y: top + rh / 2 - k * (t + h / 2) };
    this.place();
  }

  async go(id: string, pick: string | null = null): Promise<void> {
    const node = this.tree.get(id);
    if (!node || this.busy || id === this.focus) return;
    const back = this.focus;
    const deeper = pathTo(this.tree, id).some((n) => n.id === back);
    const old = this.cam.cloneNode(true) as SVGElement;
    const from = { ...this.view };
    const hit = this.boxes.find((b) => b.node.id === id) ?? { x: 0, y: 0 };
    this.focus = id;
    this.picked = pick;
    this.draw();
    this.fit();
    this.calls.onFocus(node);
    const to = { ...this.view };
    // On the way out the map closes into the hexagon it came from, or the one that holds that
    const steps = pathTo(this.tree, back).map((n) => n.id);
    const src = this.boxes.find((b) => b.node.id !== id && steps.includes(b.node.id)) ?? { x: 0, y: 0 };
    this.busy = true;
    this.svg.prepend(old);
    old.style.pointerEvents = 'none';
    const put = (g: SVGElement, x: number, y: number, k: number, o: number) => {
      g.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
      g.style.opacity = String(Math.min(1, Math.max(0, o)));
    };
    const time = this.calm ? 160 : 460;
    const start = performance.now();
    await new Promise<void>((done) => {
      const step = () => {
        const u = document.hidden ? 1 : Math.min(1, (performance.now() - start) / time);
        const e = u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2;
        if (this.calm) {
          old.style.opacity = String(1 - e);
          this.cam.style.opacity = String(e);
        } else if (deeper) {
          const k = from.k * (1 + 7 * e);
          const [sx, sy] = [from.x + hit.x * from.k, from.y + hit.y * from.k];
          const [x, y] = [sx + (to.x - sx) * e, sy + (to.y - sy) * e];
          put(old, x - hit.x * k, y - hit.y * k, k, 1 - e * 1.7);
          put(this.cam, x, y, to.k * (0.12 + 0.88 * e), e * 1.5 - 0.35);
        } else {
          const [tx, ty] = [to.x + src.x * to.k, to.y + src.y * to.k];
          const [x, y] = [from.x + (tx - from.x) * e, from.y + (ty - from.y) * e];
          put(old, x, y, from.k * (1 - 0.88 * e), 1 - e * 1.6);
          const k = to.k * (1 + 5 * (1 - e));
          put(this.cam, x - src.x * k, y - src.y * k, k, e * 1.5 - 0.4);
        }
        if (u < 1) requestAnimationFrame(step);
        else done();
      };
      step();
    });
    old.remove();
    this.cam.style.opacity = '';
    this.busy = false;
    this.quietUntil = performance.now() + 200;
    this.draw(); // what came in meanwhile
    this.fit();
  }

  // ---- Drawing --------------------------------------------------------------------------------------------------

  private draw(): void {
    const { tree, focus } = this;
    this.boxes = layLevel(tree, focus);
    const work = atWork(tree);
    const [land, things] = [el('g'), el('g')];
    this.units = [];
    this.drawLand(land, work);
    for (const b of this.boxes) things.append(this.drawBox(b, work));
    this.cam.replaceChildren(land, ...this.units.map((u) => u.unit), things);
    this.place();
    cancelAnimationFrame(this.frame);
    if (this.units.length > 0) this.march();
  }

  /** The pieces, the seams between them, and the one outline that holds them all. */
  private drawLand(g: SVGElement, work: Map<string, number>): void {
    const pieces = landOf(this.boxes);
    const open = this.boxes.find((b) => b.hub && b.piece);
    const inFolder = (b: HexBox) => b === open || (open !== undefined && b.joined === open.node.id);
    const seg = (a: number[], b: number[]) => `M${a.map(at1).join(' ')}L${b.map(at1).join(' ')}`;
    const lines = { seam: '', folder: '', outline: '' };
    const walls = el('g');
    const tops = el('g');
    pieces.forEach((p, i) => {
      const n = p.box.node;
      const mine = inFolder(p.box);
      const hot = work.has(n.id) || (n.kind !== 'chat' && warmth(n.at) === 1);
      tops.append(
        el('path', {
          d: p.tiles.map(([x, y]) => outline(TILE, x, y)).join(''),
          'data-hex': n.id,
          class: `hex-piece${mine ? ' mine' : ''}${hot ? ' hot' : ''}${n.id === this.picked ? ' on' : ''}`,
          style: `--tone:${(i % 3) * 0.9}%`,
        })
      );
      for (const e of p.edges) {
        if (!e.beside) {
          lines.outline += seg(e.from, e.to);
          if (e.to[0] < e.from[0]) walls.append(el('path', { d: `${seg(e.from, e.to)}v${THICK}L${at1(e.from[0])} ${at1(e.from[1] + THICK)}Z`, class: 'hex-side' }));
        } else if (mine !== inFolder(e.beside)) {
          if (mine) lines.folder += seg(e.from, e.to);
        } else if (p.box.node.id < e.beside.node.id) lines.seam += seg(e.from, e.to);
      }
      const count = Math.min(3, work.get(n.id) ?? 0);
      if (count > 0) {
        const path = el('path', { d: `M${around(p).map((c) => c.map(at1).join(' ')).join('L')}Z`, class: 'hex-round' }) as SVGPathElement;
        tops.append(path);
        for (let k = 0; k < count; k++) this.units.push({ unit: unitStone(), path, from: k / count });
      }
    });
    g.append(walls, tops, el('path', { d: lines.seam, class: 'hex-seam' }), el('path', { d: lines.folder, class: 'hex-seam folder' }), el('path', { d: lines.outline, class: 'hex-outline' }));
  }

  private march(): void {
    const step = () => {
      const t = performance.now() / (this.calm ? 24000 : 11000);
      for (const { unit, path, from } of this.units) {
        const u = (t + from) % 1;
        const at = path.getPointAtLength(path.getTotalLength() * u); // around what it works on, again and again
        unit.setAttribute('transform', `translate(${at.x} ${at.y})`);
      }
      this.frame = requestAnimationFrame(step);
    };
    step();
  }

  private drawCell(g: SVGElement, n: HexNode, x: number, y: number, r: number, working: boolean): void {
    const [fill, opacity] = paint(n);
    const hot = n.kind === 'chat' ? isWorking(n) || n.status === 'needs_you' : warmth(n.at) === 1;
    if (hot || working) g.append(el('ellipse', { cx: x, cy: y, rx: r * 2.2, ry: r * 1.75, fill: 'url(#hex-glow)' }));
    const cell = el('g', { transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})` });
    const high = 4; // one size and one thickness for everything; what matters more is brighter, not bigger
    const color = opacity >= 0.95 ? fill : `color-mix(in srgb, ${fill} ${Math.round(opacity * 100)}%, var(--bg))`;
    cell.append(...stone(r - 0.8, high, color));
    const minis = Math.min(7, n.inside);
    if (minis > 0) {
      const q = r * 0.235;
      const small = lying(q);
      const d = comb(minis, q * 1.12).at.map(([u, v]) => onScreen(u, v)).map(([a, b]) => outline(small, a, b - high)).join('');
      cell.append(el('path', { d, class: opacity > 0.6 ? 'hex-mini dark' : 'hex-mini' }));
    }
    cell.append(el('title', {}, `${n.label}${n.inside ? ` · ${n.inside} inside` : ''}`));
    g.append(cell);
  }

  private drawBox(b: HexBox, work: Map<string, number>): SVGElement {
    const n = b.node;
    const text = el('g', { class: 'hex-text' });
    if (!b.piece) {
      text.append(el('text', { class: 'hex-title font-editorial', x: b.x, y: b.y }, cut(n.label.replace(/[-_]/g, ' '), 44)));
      if (b.lines[0]) text.append(el('text', { class: 'hex-about', x: b.x, y: b.y + 21 }, b.lines[0]));
      return text;
    }
    const g = el('g', { 'data-hex': n.id, class: 'hex-box' });
    const high = (b.comb.height * 0.74) / 2;
    const count = b.comb.at.length;
    const cells = Array.from({ length: count }, (_, i) => b.cells[i] ?? (n.inside > 0 && !b.hub ? { ...n, inside: 0 } : n));
    // The comb stands on the tiles of the land, not between them
    const [u, v] = onBoard(b.x, b.box.top + high + 3);
    const [su, sv] = snap(u + b.comb.at[0][0], v + b.comb.at[0][1]);
    const spots = b.comb.at.map((c) => onScreen(su + c[0] - b.comb.at[0][0], sv + c[1] - b.comb.at[0][1]));
    [...cells.keys()].sort((p, q) => spots[p][1] - spots[q][1]).forEach((i) => this.drawCell(g, cells[i], spots[i][0], spots[i][1], HEX, work.has(cells[i].id)));
    const state = stateOf(n);
    const label = cut(n.label, 24);
    const y = Math.max(...spots.map((c) => c[1])) + 29;
    const name = el('text', { class: 'hex-name', x: b.x, y }, label);
    if (state) name.append(el('tspan', { class: 'hex-state', dx: 6 }, state));
    text.append(name);
    b.lines.forEach((line, i) => text.append(el('text', { class: 'hex-about', x: b.x, y: y + 17 + i * 16 }, line)));
    if (n.kind === 'chat' && !n.pastKey && n.loop) {
      const c = corners(6.5);
      const mark = el('g', { transform: `translate(${b.x - (label.length * 8 + state.length * 6.4) / 2 - 16} ${y - 5})`, class: 'hex-loop' });
      c.forEach((p, i) => mark.append(el('path', { d: `M${p}L${c[(i + 1) % 6]}`, class: n.loop![Math.floor((i * n.loop!.length) / 6)] })));
      text.append(mark);
    }
    g.append(text);
    return g;
  }
}
