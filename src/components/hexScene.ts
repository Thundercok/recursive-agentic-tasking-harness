import { HEX, ROOT, atWork, comb, cut, isWorking, layLevel, pathTo, type HexBox, type HexNode, type HexTree } from '../engine/hexMap';
import { layTerritories } from '../engine/territory';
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
const hexPath = (r: number) => `M${corners(r).map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L')}Z`;
const TOP = hexPath(HEX - 1);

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
    this.svg.replaceChildren();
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
    const l = Math.min(...this.boxes.map((b) => b.box.left)) - 58;
    const t = Math.min(...this.boxes.map((b) => b.box.top)) - 44;
    const w = Math.max(...this.boxes.map((b) => b.box.left + b.box.width)) + 58 - l;
    const h = Math.max(...this.boxes.map((b) => b.box.top + b.box.height)) + 44 - t;
    const { left, top, right, bottom } = this.room;
    const [rw, rh] = [Math.max(200, width - left - right), Math.max(160, height - top - bottom)];
    const k = Math.min(1.15, rw / w, rh / h);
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
    const [land, links, combs] = [el('g'), el('g', { class: 'hex-links' }), el('g')];
    this.units = [];
    this.drawLand(land);
    const byId = new Map(this.boxes.map((b) => [b.node.id, b]));
    for (const b of this.boxes) {
      const hub = b.joined ? byId.get(b.joined) : undefined;
      if (hub) this.drawLink(links, hub, b, work.get(b.node.id) ?? 0);
      combs.append(this.drawBox(b, work));
    }
    this.cam.replaceChildren(land, links, combs, ...this.units.map((u) => u.unit));
    this.place();
    cancelAnimationFrame(this.frame);
    if (this.units.length > 0) this.march();
  }

  /** Faint land under everything that is inside one thing: what stands on the same land belongs together. */
  private drawLand(g: SVGElement): void {
    const open = this.boxes.find((b) => b.hub && b.joined);
    const mine = open ? this.boxes.filter((b) => b === open || b.joined === open.node.id) : this.boxes;
    if (mine.length < 2) return;
    const lands = layTerritories(
      mine.map((b, i) => {
        if (b.hub) return { id: String(i), x: b.joined ? b.x - 24 : b.x - 60, y: -34, width: 120, height: b.joined ? 70 : 92 };
        const text = Math.max(Math.min(26, b.node.label.length) * 8.2 + 34, ...b.lines.map((l) => l.length * 6.6));
        const [near, far] = [b.x - (b.side * b.comb.width) / 2, b.textX + b.side * text];
        return { id: String(i), x: Math.min(near, far), y: b.box.top + 4, width: Math.abs(far - near), height: b.box.height - 8 };
      })
    );
    const edges = new Map<string, number>();
    for (const l of lands) {
      l.tones.forEach((d, tone) => g.append(el('path', { d, class: `hex-ground-${tone}` })));
      for (const edge of l.border.split('M').filter(Boolean)) {
        const [a, b] = edge.split('L');
        const key = a < b ? `${a}L${b}` : `${b}L${a}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    }
    g.append(el('path', { class: 'hex-shore', d: [...edges].filter(([, n]) => n === 1).map(([k]) => `M${k}`).join('') }));
  }

  private drawLink(g: SVGElement, hub: HexBox, b: HexBox, working: number): void {
    const from = hub.x + (b.side || -1) * (hub.node.id === this.focus ? 26 : hub.comb.width / 2 + 4);
    const to = b.hub ? b.x + b.comb.width / 2 + 4 : b.x - b.side * (b.comb.width / 2 + 5);
    const mid = (from + to) / 2;
    const path = el('path', {
      d: b.hub ? `M${from} 0L${to} 0` : `M${from} ${hub.y}C${mid} ${hub.y} ${mid} ${b.y} ${to} ${b.y}`,
      class: `hex-link${b.node.kind === 'chat' ? ' chat' : ''}${working ? ' working' : ''}`,
      'stroke-opacity': working || b.hub ? 0.7 : b.node.kind === 'chat' ? 0.5 : warmth(b.node.at) === 1 ? 0.55 : 0.22,
    }) as SVGPathElement;
    g.append(path);
    const count = Math.min(3, working);
    for (let i = 0; i < count; i++) this.units.push({ unit: el('path', { d: hexPath(4.5), class: 'hex-unit' }), path, from: i / count });
  }

  private march(): void {
    const step = () => {
      const t = performance.now() / (this.calm ? 9000 : 2600);
      for (const { unit, path, from } of this.units) {
        const u = (t + from) % 1;
        const at = path.getPointAtLength(path.getTotalLength() * (u < 0.5 ? u * 2 : 2 - u * 2)); // there and back: a loop
        unit.setAttribute('transform', `translate(${at.x} ${at.y})`);
      }
      this.frame = requestAnimationFrame(step);
    };
    step();
  }

  private drawCell(g: SVGElement, n: HexNode, x: number, y: number, r: number, working: boolean): void {
    const [fill, opacity] = paint(n);
    const hot = n.kind === 'chat' ? isWorking(n) || n.status === 'needs_you' : warmth(n.at) === 1;
    const high = (hot || working ? 3 : 1.6) * (r / HEX);
    const top = r === HEX ? TOP : hexPath(r - 1);
    if (hot || working) g.append(el('circle', { cx: x, cy: y, r: r * 2.1, fill: 'url(#hex-glow)' }));
    const cell = el('g', { transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})` });
    // An opaque base first, so that a dim hexagon still hides the land and the side of the one behind it
    cell.append(
      el('path', { d: top, transform: `translate(0 ${high})`, class: 'hex-base' }),
      el('path', { d: top, transform: `translate(0 ${high})`, fill, 'fill-opacity': opacity * 0.42 }),
      el('path', { d: top, class: 'hex-base' }),
      el('path', { d: top, fill, 'fill-opacity': opacity, class: 'hex-top' })
    );
    const minis = Math.min(7, n.inside);
    if (minis > 0) {
      const q = r * 0.235;
      const d = hexPath(q);
      for (const [a, b] of comb(minis, q * 1.12).at) cell.append(el('path', { d, transform: `translate(${a.toFixed(1)} ${b.toFixed(1)})`, class: opacity > 0.6 ? 'hex-mini dark' : 'hex-mini' }));
    }
    cell.append(el('title', {}, `${n.label}${n.inside ? ` · ${n.inside} inside` : ''}`));
    g.append(cell);
  }

  private drawBox(b: HexBox, work: Map<string, number>): SVGElement {
    const n = b.node;
    const center = n.id === this.focus;
    const g = el('g', { 'data-hex': n.id, class: 'hex-box' });
    if (center) this.drawCell(g, { ...n, at: n.kind === 'root' ? Date.now() / 1000 : n.at }, b.x, b.y, 20, isWorking(n));
    else {
      if (!b.hub) g.append(el('rect', { class: `hex-hit${n.id === this.picked ? ' on' : ''}`, x: b.box.left, y: b.box.top, width: b.box.width, height: b.box.height, rx: 10 }));
      else g.append(el('rect', { class: 'hex-hit', x: b.box.left, y: b.box.top, width: b.box.width, height: b.box.height, rx: 10 }));
      const count = b.comb.at.length;
      const cells = Array.from({ length: count }, (_, i) => b.cells[i] ?? (n.inside > 0 ? { ...n, inside: 0 } : n));
      [...cells.keys()].sort((p, q) => b.comb.at[p][1] - b.comb.at[q][1]).forEach((i) => this.drawCell(g, cells[i], b.x + b.comb.at[i][0], b.y + b.comb.at[i][1], HEX, work.has(cells[i].id)));
    }
    const text = el('g', { class: `hex-text${center ? ' middle' : b.side < 0 ? ' end' : ''}` });
    if (center) {
      const words = cut(n.label.replace(/[-_]/g, ' '), 44).split(' ').reduce<string[]>((out, w) => {
        const last = out[out.length - 1];
        if (last !== undefined && last.length + w.length < 13) out[out.length - 1] = `${last} ${w}`;
        else out.push(w);
        return out;
      }, []);
      words.slice(0, 3).forEach((w, i) => text.append(el('text', { class: 'hex-title font-editorial', x: b.x, y: b.y + 48 + i * 24 }, w)));
    } else if (b.hub) {
      const x = b.x + b.comb.width / 2 + 12;
      text.append(el('text', { class: 'hex-name', x, y: b.y - 9 }, cut(n.label, 14)));
      b.lines.forEach((line, i) => text.append(el('text', { class: 'hex-about', x, y: b.y + 18 + i * 16 }, line)));
    } else {
      const state = stateOf(n);
      const label = cut(n.label, state ? 20 : 26);
      let y = b.y - b.textHeight / 2 + 14;
      const name = el('text', { class: 'hex-name', x: b.textX, y }, label);
      if (state) name.append(el('tspan', { class: 'hex-state', dx: 6 }, state));
      text.append(name);
      if (n.kind === 'chat' && !n.pastKey && n.loop) {
        const v = corners(6.5);
        const mark = el('g', { transform: `translate(${b.textX + b.side * (label.length * 8 + state.length * 6.4 + 24)} ${y - 5})`, class: 'hex-loop' });
        v.forEach((c, i) => mark.append(el('path', { d: `M${c}L${v[(i + 1) % 6]}`, class: n.loop![Math.floor((i * n.loop!.length) / 6)] })));
        text.append(mark);
      }
      b.lines.forEach((line, i) => text.append(el('text', { class: 'hex-about', x: b.textX, y: (y += i ? 17 : 19) }, line)));
    }
    g.append(text);
    return g;
  }
}
