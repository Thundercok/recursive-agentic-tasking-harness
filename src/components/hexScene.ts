import { HEX, ROOT, around, atWork, chatPinStyle, combSpots, computeChangeImpact, cut, isOpen, isWorking, landOf, layFilesLevel, nextPiece, onScreen, pathTo, pinSpots, terraceSpots, territoryChats, undercurrentLinks, visibleLinksAtLevel, type HexBox, type HexLinkEdge, type HexNode, type HexTree, type TerritoryChatPin } from '../engine/hexMap';
import { chatsOnMap, createTints } from '../engine/hexChats';
import { formatShortAge, liesBack } from '../engine/workGraph';
import { drawChats, pickChats, type SharedSpot } from './hexChats';

const NS = 'http://www.w3.org/2000/svg';
type Attrs = Record<string, string | number>;

export type HexHeatmapMode = 'recency' | 'files' | 'churn' | 'chats';

export interface HexHoverInfo {
  node: HexNode;
  outgoing: Array<{ label: string; weight: number }>;
  incoming: Array<{ label: string; weight: number }>;
  indirect?: string[];
  /** True when hovering a status-colored live chat pin on a territory. */
  isChatPin?: boolean;
  chatStatus?: string;
  chatColor?: string;
  /** True for a staff between chats that change the same files. */
  shared?: { files: string[]; chats: string[] };
}

export interface SceneCalls {
  /** Went into something, or out of it; also called once at the start. */
  onFocus: (node: HexNode) => void;
  /** A click on a thing with nothing inside. */
  onPick: (node: HexNode) => void;
  /** Clicking a live chat pin on a territory jumps straight to that chat. */
  onOpenChat?: (chatId: string, pastKey?: string) => void;
  /** A staff over one file that several chats change. */
  onShared?: (filePath: string, chatIds: string[]) => void;
  /** Optional hover feedback for static import link readout, chat pins, and full descriptions. */
  onHover?: (info: HexHoverInfo | null) => void;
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
  if (liesBack(n.pastKey, n.status)) return formatShortAge((Date.now() / 1000 - n.at) / 60);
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

function paint(
  n: HexNode,
  heatmapMode: HexHeatmapMode,
  metrics: { maxInside: number; maxChurn: number; churnById: ReadonlyMap<string, number>; pinCountById: ReadonlyMap<string, number> }
): [fill: string, opacity: number] {
  if (n.kind === 'chat') {
    if (liesBack(n.pastKey, n.status)) return ['var(--ink-secondary)', 0.65]; // the whole box is faded (`is-archived`)
    switch (n.status) {
      case 'running':
        return ['#F5F5F2', 0.96];
      case 'needs_you':
        return ['#D97757', 1];
      case 'red':
        return ['#E06C65', 0.95];
      case 'proven':
      case 'done':
        return ['#6FB592', 0.92];
      default:
        return ['var(--ink-secondary)', 0.65];
    }
  }
  if (heatmapMode === 'files') {
    const score = Math.min(1, Math.sqrt(Math.max(1, n.inside)) / Math.max(1, Math.sqrt(metrics.maxInside)));
    return ['#829fce', 0.22 + score * 0.78];
  }
  if (heatmapMode === 'churn') {
    const churn = metrics.churnById.get(n.id) ?? 0;
    if (churn <= 0) return ['var(--hex-stone-idle)', 1];
    const score = Math.min(1, Math.sqrt(churn) / Math.max(1, Math.sqrt(metrics.maxChurn)));
    return ['#E0A24E', 0.28 + score * 0.72];
  }
  if (heatmapMode === 'chats') {
    const count = metrics.pinCountById.get(n.id) ?? 0;
    if (count <= 0) return ['var(--hex-stone-idle)', 1];
    const score = Math.min(1, count / 4);
    return ['#D97757', 0.34 + score * 0.66];
  }
  if (n.status === 'red') return ['var(--danger)', 1];
  if (n.status === 'running' || n.status === 'needs_you' || n.status === 'queued') return ['var(--accent)', 1];
  return n.at > 0 ? ['var(--hex-stone)', 0.78 + warmth(n.at) * 0.22] : ['var(--hex-stone-idle)', 1];
}

/** Draws the map into an <svg> and moves through it. React only hands it the tree and hears where it is. */
export class HexScene {
  focus = ROOT;
  private picked: string | null = null;
  private hovered: string | null = null;
  private tree: HexTree = new Map();
  private rawLinks: ReadonlyArray<readonly [string, string]> = [];
  private activeLinks: HexLinkEdge[] = [];
  private boxes: HexBox[] = [];
  private heatmapMode: HexHeatmapMode = 'recency';
  private churnById: ReadonlyMap<string, number> = new Map();
  private levelMetrics = {
    maxInside: 1,
    maxChurn: 1,
    churnById: new Map<string, number>() as ReadonlyMap<string, number>,
    pinCountById: new Map<string, number>() as ReadonlyMap<string, number>,
  };
  private view = { x: 0, y: 0, k: 1 };
  private fitted = 1;
  private size = 1;
  private moved = false; // the user panned or zoomed: leave the view alone
  private busy = false;
  private quietUntil = 0;
  private cam = el('g');
  private shared: SharedSpot[] = [];
  private readonly tints = createTints();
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
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (hit && this.press(hit)) return;
      const id = this.idAt(e);
      if (id) this.click(id);
    });
    on('pointercancel', () => (this.drag = null));
    on('pointerleave', () => this.light(null));
    on('wheel', (e) => this.wheel(e), { passive: false });
    on('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && this.press(e.target as Element)) e.preventDefault();
      else this.steer(e);
    });
    on('focusin', (e) => {
      if (e.target !== svg) this.light(this.idOf(e.target as Element)); // a bar or a staff
      else if (svg.matches(':focus-visible') && !this.hovered) this.light(nextPiece(this.boxes, null, 'right'));
    });
    on('focusout', () => this.light(null));
    const key = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (e.key !== 'Escape' || e.defaultPrevented || !svg.isConnected || svg.getClientRects().length === 0 || t?.closest('input, textarea, [contenteditable], [role="dialog"], [role="menu"]')) return;
      if (this.up()) e.preventDefault();
    };
    window.addEventListener('keydown', key);
    this.off.push(() => window.removeEventListener('keydown', key));
    const size = new ResizeObserver(() => { if (!this.moved && this.tree.size && !this.busy) { this.draw(); this.fit(); } });
    size.observe(svg);
    this.off.push(() => size.disconnect());
  }

  destroy(): void {
    this.off.forEach((f) => f());
    this.svg.querySelectorAll(':scope > g').forEach((g) => g.remove()); // not the <defs>: the light is in there
  }

  setRoom(room: Room): void {
    if (JSON.stringify(room) === JSON.stringify(this.room)) return;
    this.room = room;
    if (!this.moved && !this.busy && this.tree.size) { this.draw(); this.fit(); }
  }

  setHeatmap(mode: HexHeatmapMode, churnById: ReadonlyMap<string, number>): void {
    this.heatmapMode = mode;
    this.churnById = churnById;
    if (this.tree.size > 0 && !this.busy) {
      this.draw();
    }
  }

  update(tree: HexTree, links: ReadonlyArray<readonly [string, string]> = []): void {
    const first = this.tree.size === 0;
    this.tree = tree;
    this.rawLinks = links;
    const gone = !tree.has(this.focus);
    if (gone) this.focus = ROOT;
    if (this.busy) return; // drawn when the way in has ended
    const before = this.boxes.length;
    this.draw();
    if (first || gone || (!this.moved && before !== this.boxes.length)) this.fit();
    const node = tree.get(this.focus);
    if (node && (first || gone)) this.calls.onFocus(node);
  }

  /** Marks a chat or file that was picked elsewhere, zooming to the level it is on. */
  reveal(id: string): void {
    const n = this.tree.get(id);
    if (!n || id === this.focus || (this.picked === id && this.boxes.some((b) => b.node.id === id))) return;
    this.picked = id;
    if (n.parent && !this.boxes.some((b) => b.node.id === id)) void this.go(n.parent, id);
    else {
      this.draw();
      this.syncFocus(this.hovered ?? this.picked);
    }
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
    const host = this.boxes.find((b) => b.terraces?.some((t) => t.node.id === id));
    if (host && host.node.id !== this.focus) {
      void this.go(host.node.id);
      return;
    }
    if (id !== this.focus && n.inside > 0) void this.go(id);
    else {
      this.picked = id === this.focus ? null : id;
      this.draw();
      this.calls.onPick(n);
    }
  }

  /** The mark of a chat, or a staff between chats: whether there was one. */
  private press(at: Element): boolean {
    const pinId = at.closest<SVGElement>('[data-chat-pin]')?.dataset.chatPin;
    if (pinId) {
      const pinNode = this.tree.get(`chat:${pinId}`);
      if (pinNode && this.calls.onOpenChat) this.calls.onOpenChat(pinId, pinNode.pastKey);
      else if (pinNode) this.calls.onPick(pinNode);
      return true;
    }
    const spot = this.shared[Number(at.closest<SVGElement>('[data-shared]')?.dataset.shared ?? NaN)];
    if (!spot) return false;
    // Several files: one step further in each of them has its own
    if (spot.files.length > 1 && spot.boxId !== this.focus && (this.tree.get(spot.boxId)?.inside ?? 0) > 0) void this.go(spot.boxId);
    else this.calls.onShared?.(spot.files[0].path, spot.files[0].chats);
    return true;
  }

  private idAt(e: { clientX: number; clientY: number }): string | null {
    return this.idOf(document.elementFromPoint(e.clientX, e.clientY));
  }

  private idOf(hit: Element | null): string | null {
    const pin = hit?.closest<SVGElement>('[data-chat-pin]')?.dataset.chatPin;
    if (pin) return `pin:${pin}`;
    const shared = hit?.closest<SVGElement>('[data-shared]')?.dataset.shared;
    if (shared) return `shared:${shared}`;
    return hit?.closest<SVGElement>('[data-hex]')?.dataset.hex ?? null;
  }

  private syncFocus(targetId: string | null): void {
    const related = new Set<string>();
    if (targetId) {
      related.add(targetId);
      for (const edge of this.activeLinks) {
        if (edge.fromId === targetId) related.add(edge.toId);
        if (edge.toId === targetId) related.add(edge.fromId);
      }
    }
    this.cam.classList.toggle('hex-focus', Boolean(targetId));
    this.cam.querySelectorAll<SVGElement>('[data-hex]').forEach((node) => {
      const id = node.dataset.hex ?? '';
      node.classList.toggle('is-rel', !targetId || related.has(id));
      node.classList.toggle('is-dim', Boolean(targetId) && !related.has(id));
    });
    this.cam.querySelectorAll<SVGElement>('[data-link-from]').forEach((edgeEl) => {
      const from = edgeEl.dataset.linkFrom;
      const to = edgeEl.dataset.linkTo;
      edgeEl.classList.remove('is-out', 'is-in', 'is-dim', 'is-under');
      if (!targetId) {
        if (edgeEl.dataset.undercurrent === '1') edgeEl.classList.add('is-under');
        else edgeEl.classList.add('is-dim');
        return;
      }
      if (from === targetId) edgeEl.classList.add('is-out');
      else if (to === targetId) edgeEl.classList.add('is-in');
      else edgeEl.classList.add('is-dim');
    });
  }

  /** The map without a mouse: arrows go from piece to piece, Enter goes in or opens, Escape goes out. */
  private steer(e: KeyboardEvent): void {
    const way = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const)[e.key as 'ArrowLeft'];
    const at = /^(pin|shared):/.test(this.hovered ?? '') ? null : this.hovered;
    if (way) {
      const to = nextPiece(this.boxes, at, way);
      if (to) this.light(to);
    } else if ((e.key === 'Enter' || e.key === ' ') && at && !this.busy) {
      const host = this.boxes.find((b) => b.terraces?.some((t) => t.node.id === at));
      const into = host && host.node.id !== this.focus ? host.node.id : at;
      const goesIn = into !== this.focus && (this.tree.get(into)?.inside ?? 0) > 0;
      if (goesIn) void this.go(into).then(() => this.light(nextPiece(this.boxes, null, 'right')));
      else this.click(at);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  private light(id: string | null): void {
    if (id && !/^(pin|shared):/.test(id)) this.svg.setAttribute('aria-activedescendant', `hex-${id}`);
    else this.svg.removeAttribute('aria-activedescendant');
    const changed = this.hovered !== id;
    this.hovered = id;
    const isPin = Boolean(id && id.startsWith('pin:'));
    const pinChatId = isPin ? id!.slice('pin:'.length) : null;
    this.cam.querySelectorAll('.lit').forEach((e) => {
      const elNode = e as SVGElement;
      if (isPin) {
        if (elNode.dataset.chatPin !== pinChatId) elNode.classList.remove('lit');
      } else if (elNode.dataset.hex !== id) {
        elNode.classList.remove('lit');
      }
    });
    if (isPin && pinChatId) {
      this.cam.querySelectorAll(`[data-chat-pin="${CSS.escape(pinChatId)}"]`).forEach((e) => e.classList.add('lit'));
    } else if (id) {
      this.cam.querySelectorAll(`[data-hex="${CSS.escape(id)}"]`).forEach((e) => e.classList.add('lit'));
    }
    const spot = id?.startsWith('shared:') ? this.shared[Number(id.slice('shared:'.length))] : undefined;
    const own = pinChatId && this.cam.querySelector(`.hex-bar[data-chat-pin="${CSS.escape(pinChatId)}"]`) ? [pinChatId] : null;
    pickChats(this.cam, spot?.chats ?? own, Boolean(spot));
    this.svg.style.cursor = id ? 'pointer' : 'grab';
    this.syncFocus(isPin || spot ? this.picked : (id ?? this.picked));
    if (changed && this.calls.onHover) {
      if (spot) {
        const chats = spot.chats.map((c) => this.tree.get(`chat:${c}`)?.label ?? c);
        this.calls.onHover({ node: this.tree.get(spot.boxId) ?? this.tree.get(ROOT)!, outgoing: [], incoming: [], shared: { files: spot.files.map((f) => f.path), chats } });
        return;
      }
      if (isPin && pinChatId) {
        const chatNode = this.tree.get(`chat:${pinChatId}`) ?? null;
        if (!chatNode) {
          this.calls.onHover(null);
        } else {
          const style = chatPinStyle(chatNode.status, liesBack(chatNode.pastKey, chatNode.status));
          this.calls.onHover({
            node: chatNode,
            outgoing: [],
            incoming: [],
            isChatPin: true,
            chatStatus: stateOf(chatNode),
            chatColor: style.color,
          });
        }
        return;
      }
      const node = id ? this.tree.get(id) ?? null : null;
      if (!node || node.kind === 'root') {
        this.calls.onHover(null);
      } else {
        const outgoing = this.activeLinks
          .filter((l) => l.fromId === node.id)
          .map((l) => ({ label: this.tree.get(l.toId)?.label ?? l.toId, weight: l.weight }));
        const incoming = this.activeLinks
          .filter((l) => l.toId === node.id)
          .map((l) => ({ label: this.tree.get(l.fromId)?.label ?? l.fromId, weight: l.weight }));
        const impact = computeChangeImpact(this.activeLinks, node.id);
        this.calls.onHover({
          node,
          outgoing,
          incoming,
          indirect: impact.indirect.map((hit) => this.tree.get(hit)?.label ?? hit),
        });
      }
    }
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
    this.cam.classList.toggle('hex-zoomed', this.view.k > this.fitted * 1.22);
  }

  fit(): void {
    const rect = this.svg.getBoundingClientRect();
    const width = this.svg.clientWidth || rect.width;
    const height = this.svg.clientHeight || rect.height;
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
    // On a phone the whole map would be too small to read: it is shown at a size that can be read, and dragged
    const k = width < 640 ? Math.min(1, Math.max(room, 0.72)) : Math.min(this.size, room);
    this.fitted = k;
    this.moved = false;
    const middle = top + rh / 2 - k * (t + h / 2);
    this.view = { k, x: left + rw / 2 - k * (l + w / 2), y: k * h > rh ? top - k * t : middle };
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
    const availableW = Math.max(200, this.svg.clientWidth - this.room.left - this.room.right);
    const availableH = Math.max(160, this.svg.clientHeight - this.room.top - this.room.bottom);
    this.boxes = layFilesLevel(tree, focus, Math.max(0.7, Math.min(5, availableW / availableH)));
    this.activeLinks = visibleLinksAtLevel(tree, this.boxes, this.rawLinks);
    const work = atWork(tree);
    const pinsByTerritory = territoryChats(tree, this.boxes);
    const pinCountById = new Map<string, number>();
    let maxInside = 1;
    let maxChurn = 1;
    for (const b of this.boxes) {
      if (!b.piece) continue;
      if (b.node.inside > maxInside) maxInside = b.node.inside;
      const c = this.churnById.get(b.node.id) ?? 0;
      if (c > maxChurn) maxChurn = c;
      pinCountById.set(b.node.id, pinsByTerritory.get(b.node.id)?.length ?? 0);
    }
    this.levelMetrics = { maxInside, maxChurn, churnById: this.churnById, pinCountById };
    const [land, linksLayer, things, pinsLayer] = [
      el('g'),
      el('g', { class: 'hex-links', style: 'pointer-events:none' }),
      el('g'),
      el('g', { class: 'hex-pins' }),
    ];
    this.drawLand(land, work);
    this.drawLinks(linksLayer);
    const conflicted = this.conflictedIds();
    for (const b of this.boxes) things.append(this.drawBox(b, work, conflicted));
    // The other colours say something else about a hexagon, so the chats' own stay away from them
    const cells = [...things.querySelectorAll<SVGElement>('[data-cell]')];
    const plan = chatsOnMap(tree, cells.map((c) => c.dataset.cell!), this.tints);
    const named = new Set(plan?.chats.map((c) => c.id));
    for (const b of this.boxes) {
      const pins = pinsByTerritory.get(b.node.id)?.filter((p) => !named.has(p.chatId)); // a bar says it already
      if (pins && pins.length > 0) {
        this.drawTerritoryPins(pinsLayer, b, pins);
      }
    }
    this.cam.replaceChildren(land, linksLayer, things, pinsLayer);
    this.shared = plan ? drawChats(this.cam, tree, cells, plan, false).shared : [];
    this.cam.classList.toggle('hex-has-chats', named.size > 0);
    this.syncFocus(this.hovered && !this.hovered.startsWith('pin:') && !this.hovered.startsWith('shared:') ? this.hovered : this.picked);
    this.place();
  }

  private drawTerritoryPins(g: SVGElement, b: HexBox, pins: readonly TerritoryChatPin[]): void {
    const shown = pins.slice(0, 5);
    const spots = pinSpots(b, shown.length);
    shown.forEach((pin, idx) => {
      const [px, py] = spots[idx];
      const grp = el('g', {
        class: `hex-chat-pin${pin.pulsing ? ' is-running' : ''}${liesBack(pin.node.pastKey, pin.node.status) ? ' is-archived' : ''}`,
        'data-chat-pin': pin.chatId,
        'data-pin-status': pin.node.status ?? 'pinned',
        'data-testid': `hex-chat-pin-${pin.chatId}`,
        transform: `translate(${at1(px)} ${at1(py)})`,
        role: 'button',
        'aria-label': `Open chat ${pin.node.label} (${stateOf(pin.node)})`,
      });
      // Soft status halo
      grp.append(el('circle', { r: 8.4, fill: pin.color, 'fill-opacity': pin.pulsing ? 0.30 : 0.22, class: 'hex-pin-halo' }));
      if (pin.pulsing) {
        grp.append(el('circle', { r: 7.4, fill: 'none', stroke: pin.color, 'stroke-width': 1.3, class: 'hex-pin-pulse' }));
      }
      grp.append(el('circle', { r: 4.5, fill: pin.color, stroke: 'var(--bg)', 'stroke-width': 1.15, class: 'hex-pin-core' }));
      // Generous invisible pointer hit target
      grp.append(el('circle', { r: 9.5, fill: 'transparent' }));
      grp.append(el('title', {}, `${pin.node.label} · ${stateOf(pin.node)}`));
      g.append(grp);
    });
  }

  private conflictedIds(): Set<string> {
    const who = new Map<string, number>();
    for (const n of this.tree.values()) {
      if (!isOpen(n)) continue;
      for (const t of n.touchedTargets ?? []) if (t.startsWith('file:')) who.set(t, (who.get(t) ?? 0) + 1);
    }
    const out = new Set<string>();
    for (const [file, count] of who) {
      if (count < 2) continue;
      for (const n of pathTo(this.tree, file)) out.add(n.id);
    }
    return out;
  }

  private drawLinks(g: SVGElement): void {
    const under = new Set(undercurrentLinks(this.activeLinks).map((e) => `${e.fromId}->${e.toId}`));
    for (const edge of this.activeLinks) {
      const key = `${edge.fromId}->${edge.toId}`;
      const grp = el('g', {
        class: under.has(key) ? 'hex-link is-under' : 'hex-link is-dim',
        'data-link-from': edge.fromId,
        'data-link-to': edge.toId,
        'data-undercurrent': under.has(key) ? '1' : '0',
      });
      const width = Math.min(2.2, 1.05 + Math.log2(edge.weight + 1) * 0.28);
      grp.append(
        el('path', {
          d: `M${at1(edge.x1)} ${at1(edge.y1)} Q${at1(edge.cx)} ${at1(edge.cy)} ${at1(edge.x2)} ${at1(edge.y2)}`,
          class: 'hex-link-path',
          'stroke-width': width.toFixed(2),
        })
      );
      const t = 0.54;
      const dx = (1 - t) * (1 - t) * edge.x1 + 2 * (1 - t) * t * edge.cx + t * t * edge.x2;
      const dy = (1 - t) * (1 - t) * edge.y1 + 2 * (1 - t) * t * edge.cy + t * t * edge.y2;
      const angle = Math.atan2((1 - t) * (edge.cy - edge.y1) + t * (edge.y2 - edge.cy), (1 - t) * (edge.cx - edge.x1) + t * (edge.x2 - edge.cx)) * 180 / Math.PI;
      grp.append(el('path', { d: 'M-4.0 -3.1 L1.8 0 L-4.0 3.1', transform: `translate(${at1(dx)} ${at1(dy)}) rotate(${angle})`, class: 'hex-link-dot' }));
      g.append(grp);
    }
  }

  /** Each island's own plinth, hugging its stones, with sea between islands. */
  private drawLand(g: SVGElement, work: Map<string, number>): void {
    const pieces = landOf(this.boxes);
    const conflicted = this.conflictedIds();
    pieces.forEach((p) => {
      const n = p.box.node;
      const ring = around(p);
      if (ring.length < 3) return;
      const d = `M${ring.map(([x, y]) => `${at1(x)} ${at1(y)}`).join('L')}Z`;
      const hot = work.has(n.id);
      const clash = conflicted.has(n.id);
      g.append(el('path', { d, class: 'hex-plinth-lip', transform: 'translate(0 5)' }));
      g.append(
        el('path', {
          d,
          'data-hex': n.id,
          class: `hex-plinth${hot ? ' hot' : ''}${clash ? ' clash' : ''}${n.id === this.picked ? ' on' : ''}`,
        })
      );
    });
  }

  private drawCell(g: SVGElement, n: HexNode, ownerId: string, x: number, y: number, r: number, working: boolean, clash = false): void {
    const targetNode = this.heatmapMode === 'recency' ? n : (this.tree.get(ownerId) ?? n);
    let [fill, opacity] = paint(targetNode, this.heatmapMode, this.levelMetrics);
    if (this.heatmapMode === 'recency' && clash) [fill, opacity] = ['var(--danger)', 1];
    else if (this.heatmapMode === 'recency' && working) [fill, opacity] = ['var(--accent)', 1];
    const hot = n.kind === 'chat' ? isWorking(n) || n.status === 'needs_you' : warmth(n.at) === 1;
    // Its light says "changed just now", so it belongs to the colours that say when
    const glow = working || (n.kind === 'chat' && hot);
    if (glow) g.append(el('ellipse', { cx: x, cy: y, rx: r * 2.2, ry: r * 1.75, fill: 'url(#hex-glow)' }));
    const cell = el('g', { transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})`, 'data-cell': n.id });
    const high = 4; // one size and one thickness for everything; what matters more is brighter, not bigger
    const color = opacity >= 0.95 ? fill : `color-mix(in srgb, ${fill} ${Math.round(opacity * 100)}%, var(--bg))`;
    cell.append(...stone(r - 0.8, high, color));
    cell.append(el('title', {}, `${n.label}${n.inside ? ` · ${n.inside} inside` : ''}`));
    g.append(cell);
  }

  private drawBox(b: HexBox, work: Map<string, number>, conflicted: Set<string>): SVGElement {
    const n = b.node;
    const text = el('g', { class: 'hex-text' });
    if (!b.piece) {
      if (n.kind !== 'root') text.append(el('text', { class: 'hex-title font-editorial', x: b.x, y: b.y }, cut(n.label.replace(/[-_]/g, ' '), 44)));
      return text;
    }
    const g = el('g', {
      'data-hex': n.id,
      class: liesBack(n.pastKey, n.status) ? 'hex-box is-archived' : 'hex-box',
      id: `hex-${n.id}`,
      role: 'button',
      'aria-label': [n.label, stateOf(n), n.about, n.inside > 0 ? `${n.inside} inside` : ''].filter(Boolean).join(', '),
    });
    const spots = combSpots(b);
    if (b.terraces?.length) {
      for (const terrace of b.terraces) {
        const tg = el('g', {
          'data-hex': terrace.node.id,
          class: `hex-box hex-terrace${b.terraces.length <= 4 ? ' is-named' : ''}`,
          id: `hex-${terrace.node.id}`,
          role: 'button',
          'aria-label': [terrace.node.label, `${terrace.node.inside} inside`].filter(Boolean).join(', '),
        });
        const tSpots = terraceSpots(terrace);
        const tCells = Array.from({ length: tSpots.length }, (_, i) => terrace.cells[i] ?? { ...terrace.node, inside: 0 });
        [...tCells.keys()].sort((p, q) => tSpots[p][1] - tSpots[q][1]).forEach((i) => this.drawCell(tg, tCells[i], terrace.node.id, tSpots[i][0], tSpots[i][1], HEX, work.has(tCells[i].id) || work.has(terrace.node.id) || work.has(n.id), conflicted.has(terrace.node.id) || conflicted.has(tCells[i].id) || conflicted.has(n.id)));
        const ty = Math.max(...tSpots.map((c) => c[1])) + 20;
        tg.append(el('text', { class: 'hex-terrace-name', x: terrace.x, y: ty }, terrace.label));
        g.append(tg);
      }
    } else {
      const count = b.comb.at.length;
      const cells = Array.from({ length: count }, (_, i) => b.cells[i] ?? (n.inside > 0 && !b.hub ? { ...n, inside: 0 } : n));
      [...cells.keys()].sort((p, q) => spots[p][1] - spots[q][1]).forEach((i) => this.drawCell(g, cells[i], n.id, spots[i][0], spots[i][1], HEX, work.has(cells[i].id) || work.has(n.id), conflicted.has(n.id) || conflicted.has(cells[i].id)));
    }
    const active = work.get(n.id) ?? 0;
    const state = conflicted.has(n.id) ? 'conflict' : active > 0 ? `${active} active` : n.kind === 'part' || n.kind === 'more' ? String(n.inside) : stateOf(n);
    const label = b.label;
    const y = Math.max(...spots.map((c) => c[1])) + 29;
    const name = el('text', { class: 'hex-name', x: b.x, y }, label);
    if (label !== n.label) name.append(el('title', {}, n.label));
    if (state) name.append(el('tspan', { class: `hex-state${conflicted.has(n.id) ? ' is-conflict' : active > 0 ? ' is-active' : ''}`, dx: 6 }, state));
    text.append(name);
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
