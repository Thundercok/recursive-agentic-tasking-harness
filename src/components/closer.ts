import { look, type Place } from '../engine/closer';

/** Draws the way between the Chats and the Files view (engine/closer.ts) over both, while React changes one for the other. */

const TIME = 460;
const WAIT = 700; // a view that is not there by then is shown without the way
const CREAM = '#FFF3EA';

interface Chats {
  svg: SVGSVGElement;
  sun: { cx: number; cy: number; r: number };
  colours: Array<[number, string]>;
}

interface Files {
  board: SVGSVGElement;
  tiles: Array<{ corners: Place[]; colour: string; lit: boolean }>;
  names: Array<Place & { text: string }>;
  middle: Place;
}

const live = (host: HTMLElement, id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].find((e) => !e.closest('[data-closer]'));
const within = (e: number, a: number, b: number) => Math.min(1, Math.max(0, (e - a) / (b - a)));

function takeChats(host: HTMLElement): Chats | null {
  const view = live(host, 'chat-orbit-view');
  const svg = view?.querySelector('svg');
  const circle = svg?.querySelector<SVGCircleElement>('circle[fill="url(#cos-sun)"]');
  if (!view || !svg || !circle || Math.abs(svg.viewBox.baseVal.width - view.clientWidth) > 1) return null;
  const [cx, cy, r] = ['cx', 'cy', 'r'].map((k) => Number(circle.getAttribute(k)));
  const colours = [...svg.querySelectorAll<SVGStopElement>('#cos-sun stop')].map((s): [number, string] => [Number(s.getAttribute('offset')), getComputedStyle(s).stopColor]);
  return { svg, sun: { cx, cy, r }, colours };
}

function takeFiles(host: HTMLElement): Files | null {
  const board = live(host, 'hex-map')?.querySelector<SVGSVGElement>('.hex-board');
  const tops = board ? [...board.querySelectorAll<SVGPathElement>('.hex-top')] : [];
  if (!board || tops.length === 0) return null;
  const to = (e: SVGGraphicsElement) => {
    const m = e.getCTM()!;
    return (x: number, y: number): Place => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f });
  };
  const tiles = tops.map((t) => {
    const put = to(t);
    const n = (t.getAttribute('d') ?? '').match(/-?[\d.]+/g)?.map(Number) ?? [];
    const corners = Array.from({ length: Math.floor(n.length / 2) }, (_, i) => put(n[2 * i], n[2 * i + 1]));
    return { corners, colour: getComputedStyle(t).fill, lit: t.closest('.hex-mine') !== null };
  });
  const names = [...board.querySelectorAll<SVGTextElement>('.hex-name')].map((t) => {
    const text = t.firstChild?.textContent ?? '';
    const after = text ? t.getComputedTextLength() - t.getSubStringLength(0, text.length) : 0; // the age behind a name counts for its middle
    return { ...to(t)(Number(t.getAttribute('x')) - after / 2, Number(t.getAttribute('y'))), text };
  });
  const all = tiles.flatMap((t) => t.corners);
  const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
  return { board, tiles, names, middle: { x: mid(all.map((p) => p.x)), y: mid(all.map((p) => p.y)) } };
}

const still = (svg: SVGSVGElement): SVGSVGElement => {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.classList.remove('orbit-enter');
  copy.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;will-change:transform,opacity;transform-origin:0 0;overflow:visible';
  return copy;
};

let stop: (() => void) | null = null;

/** Call it before the view changes; it ends when the other one can be used. */
export async function goCloser(host: HTMLElement | null, to: 'files' | 'chats'): Promise<void> {
  stop?.();
  if (!host || document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  if (to === 'files' && !host.querySelector('.sun-part')) return; // its files are not read yet: there is no map to go to
  let chats = to === 'files' ? takeChats(host) : null;
  let files = to === 'chats' ? takeFiles(host) : null;
  const first = chats?.svg ?? files?.board;
  if (!first) return;

  const cover = document.createElement('div');
  cover.dataset.closer = to;
  cover.setAttribute('aria-hidden', 'true');
  cover.className = `cosmic-canvas absolute inset-0 overflow-hidden pointer-events-none${files ? ' hex-map' : ''}`;
  cover.style.zIndex = '15';
  const firstStill = still(first);
  cover.append(firstStill);
  host.append(cover);
  let over = false;
  const end = () => {
    over = true;
    cover.remove();
    if (stop === end) stop = null;
  };
  stop = end;
  const frame = () => new Promise<number>((next) => requestAnimationFrame(next));

  for (const from = performance.now(); !over && !(chats && files); ) {
    await frame();
    chats ??= takeChats(host);
    files ??= takeFiles(host);
    if (performance.now() - from > WAIT) return end();
  }
  if (over || !chats || !files) return;

  const { clientWidth: width, clientHeight: height } = cover;
  const way = { sun: chats.sun, width, height, map: files.middle };
  const sky = to === 'files' ? firstStill : still(chats.svg);
  // The haze behind the chats stands still
  const haze = still(chats.svg);
  [...haze.children].forEach((e) => e.tagName !== 'defs' && !e.querySelector('rect') && e.tagName !== 'rect' && e.remove());
  haze.querySelectorAll('circle, text, path').forEach((e) => !e.closest('defs') && e.remove());
  sky.querySelectorAll('rect[fill^="url(#cos-nebula"]').forEach((e) => e.remove());
  // What is written on the sun goes with it, over the ground that is drawn here
  const words = still(chats.svg);
  const sunGroup = words.querySelector('circle[fill="url(#cos-sun)"]')?.parentElement;
  [...words.children].forEach((e) => e !== sunGroup && e.tagName !== 'defs' && e.remove());
  sunGroup?.querySelectorAll(':scope > circle').forEach((c) => c.remove());
  const map = to === 'chats' ? firstStill : still(files.board);
  const canvas = document.createElement('canvas');
  const dense = Math.min(2, window.devicePixelRatio || 1);
  [canvas.width, canvas.height] = [width * dense, height * dense];
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
  const board = document.createElement('div');
  board.className = 'hex-map absolute inset-0';
  board.append(map);
  cover.classList.remove('hex-map');
  cover.replaceChildren(haze, sky, canvas, words, board);
  const style = getComputedStyle(cover);
  const paper = style.backgroundImage.match(/rgba?\([^)]*\)/g)?.[1] ?? style.backgroundColor;
  const [ink, font] = [style.getPropertyValue('--ink').trim() || '#F5F5F2', style.fontFamily];
  const g = canvas.getContext('2d');
  if (!g) return end();
  const { tiles, names } = files;
  const { sun, colours } = chats;

  const draw = (e: number) => {
    const now = look(way, e);
    sky.style.transform = `translateX(${now.push.toFixed(2)}px)`;
    const k = now.r / sun.r;
    words.style.transform = `matrix(${k}, 0, 0, ${k}, ${now.cx - k * sun.cx}, ${now.cy - k * sun.cy})`;
    words.style.opacity = String(1 - within(e, 0.02, 0.3));
    // The map itself takes over from the drawing when it lies flat enough to fit on it
    const [a, b] = [now.at({ x: 0, y: files.middle.y }), now.at({ x: width, y: files.middle.y })];
    const size = (b.x - a.x) / width;
    const read = within(e, 0.84, 0.96);
    map.style.transform = `matrix(${size}, 0, 0, ${size}, ${a.x}, ${a.y - size * files.middle.y})`;
    map.style.opacity = String(read);
    canvas.style.opacity = String(1 - within(e, 0.93, 1));
    haze.style.visibility = sky.style.visibility = e > 0.92 ? 'hidden' : '';

    g.setTransform(dense, 0, 0, dense, 0, 0);
    g.globalAlpha = 1;
    g.clearRect(0, 0, width, height);
    const x = now.cx + 0.24 * now.r;
    const light = g.createRadialGradient(x, now.cy, 0, x, now.cy, 1.24 * now.r);
    for (const [at, colour] of colours) light.addColorStop(at, colour);
    g.beginPath();
    g.arc(now.cx, now.cy, now.r, 0, 2 * Math.PI);
    g.fillStyle = light;
    g.fill();
    g.globalAlpha = within(e, 0.3, 0.92); // close by, the ground is the paper one works on
    g.fillStyle = paper;
    g.fill();

    const shown = within(e, 0.06, 0.4);
    const own = within(e, 0.2, 0.85);
    for (const t of tiles) {
      g.beginPath();
      t.corners.forEach((p, i) => {
        const q = now.at(p);
        if (i === 0) g.moveTo(q.x, q.y);
        else g.lineTo(q.x, q.y);
      });
      g.closePath();
      g.globalAlpha = shown * (1 - own) * (t.lit ? 0.95 : 0.24);
      g.fillStyle = CREAM;
      g.fill();
      g.globalAlpha = shown * own;
      g.fillStyle = t.colour;
      g.fill();
    }
    g.globalAlpha = within(e, 0.45, 0.8) * (1 - read);
    g.fillStyle = ink;
    g.textAlign = 'center';
    g.font = `600 ${(11 + 4 * e).toFixed(1)}px ${font}`;
    for (const n of names) {
      const q = now.at(n);
      g.fillText(n.text, q.x, q.y);
    }
  };

  const from = performance.now();
  for (let u = 0; !over; ) {
    const s = u * u * (3 - 2 * u);
    draw(to === 'files' ? s : 1 - s);
    if (u >= 1) break;
    u = Math.min(1, ((await frame()) - from) / TIME);
  }
  end();
}
