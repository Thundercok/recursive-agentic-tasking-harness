import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { ChatMark, TreeItem } from '../engine/chatTree';
import { computeUniverseLayout, FLAT, NAME_CHARS, type UniversePlanet, type UniverseRoom, type UniverseSystem } from '../engine/universeLayout';
import { CosmicDefs, CosmicStarfield, truncateLabel } from './CosmicDefs';

const TONE: Record<ChatMark, 'warm' | 'live' | 'bad' | 'done'> = { waiting: 'warm', running: 'live', failed: 'bad', '': 'done' };
const SAYS: Record<ChatMark, string> = { waiting: 'needs you', running: 'running', failed: 'failed', '': 'done' };
const INK: Record<ChatMark, string> = { waiting: 'var(--accent)', running: 'var(--ink)', failed: 'var(--danger)', '': 'var(--ink-secondary)' };

const button = (go: () => void) => ({
  role: 'button',
  tabIndex: 0,
  onClick: (e: MouseEvent) => {
    e.stopPropagation();
    go();
  },
  onKeyDown: (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    go();
  },
});

/** Projects: everything there is, at once. Each project is a system one can enter, each chat a planet one can open. */
export function UniverseView({
  root,
  room,
  dimmed = false,
  onEnter,
  onOpenChat,
  onMenu,
}: {
  root: TreeItem;
  room: UniverseRoom;
  /** Behind an open chat. */
  dimmed?: boolean;
  onEnter: (project: TreeItem) => void;
  onOpenChat: (chat: TreeItem) => void;
  onMenu: (e: MouseEvent, item: TreeItem) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 740 });
  const [pointed, setPointed] = useState<string | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 120 && r.height > 120) setSize({ width: Math.round(r.width), height: Math.round(r.height) });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const { edge, systems, drifting } = useMemo(
    () => computeUniverseLayout(root, size.width, size.height, room),
    [root, room, size.height, size.width]
  );

  const point = (key: string) => ({
    onMouseEnter: () => setPointed(key),
    onMouseLeave: () => setPointed((now) => (now === key ? null : now)),
    onFocus: () => setPointed(key),
    onBlur: () => setPointed((now) => (now === key ? null : now)),
  });

  const planet = (p: UniversePlanet) => {
    const lit = pointed === p.item.key;
    const named = !dimmed && (lit || p.named);
    const about = [p.mark || lit ? SAYS[p.mark] : '', p.moons.length > 0 ? `${p.moons.length} inside` : ''].filter(Boolean).join(' · ');
    const away = p.side === 'left' ? -(p.r + 9) : p.r + 9;
    const anchor = p.side === 'left' ? 'end' : 'start';
    return (
      <g
        key={p.item.key}
        transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
        className="orbit-body"
        aria-label={`Open chat ${p.item.label} (${SAYS[p.mark]})`}
        data-testid={`universe-planet-${p.item.node?.id}`}
        onContextMenu={(e) => onMenu(e, p.item)}
        {...point(p.item.key)}
        {...button(() => onOpenChat(p.item))}
      >
        <circle r={Math.max(14, p.r * 1.9)} fill="transparent" />
        {(p.mark || lit) && (
          <circle r={p.r * 2.5} fill={`url(#cos-halo-${TONE[p.mark]})`} className={p.mark === 'running' ? 'orbit-pulse' : undefined} />
        )}
        <circle r={p.r} fill={`url(#cos-sphere-${TONE[p.mark]})`} />
        {p.moons.map((m, i) => (
          <circle key={i} cx={m.x - p.x} cy={m.y - p.y} r={m.r} fill={m.mark ? INK[m.mark] : 'var(--ink-secondary)'} fillOpacity={m.mark ? 1 : 0.7} />
        ))}
        {named && (
          <>
            <text x={away} y={about ? -1 : 4} className="orbit-label-moon" style={{ textAnchor: anchor }}>
              {truncateLabel(p.item.label, lit ? 44 : NAME_CHARS)}
            </text>
            <text x={away} y={13} className="orbit-label-about" style={{ textAnchor: anchor, fill: INK[p.mark] }}>
              {about}
            </text>
          </>
        )}
      </g>
    );
  };

  const system = (s: UniverseSystem) => {
    const lit = pointed === s.item.key;
    const reach = Math.max(s.sunR * 2, s.orbits.at(-1) ?? 0);
    return (
      <g key={s.item.key} data-testid={`universe-system-${s.item.repoId}`}>
        <g
          className="orbit-body"
          aria-label={`Enter ${s.item.label} (${s.says})`}
          onContextMenu={(e) => onMenu(e, s.item)}
          {...point(s.item.key)}
          {...button(() => onEnter(s.item))}
        >
          <ellipse
            cx={s.x}
            cy={s.y}
            rx={reach + 14}
            ry={(reach + 14) * FLAT}
            fill="url(#uni-land)"
            fillOpacity={lit ? 1 : 0.6}
          />
          {s.orbits.map((o) => (
            <ellipse key={o} cx={s.x} cy={s.y} rx={o} ry={o * FLAT} className={`orbit-arc${lit ? ' is-lit' : ''}`} />
          ))}
          <circle cx={s.x} cy={s.y} r={s.sunR * 2.7} fill="url(#cos-halo-warm)" opacity={lit ? 1 : 0.75} />
          <circle cx={s.x} cy={s.y} r={s.sunR} fill="url(#uni-sun)" />
          <text x={s.x} y={s.labelY} className="orbit-label-main" style={{ fontSize: 14 }}>
            {truncateLabel(s.item.label, 34)}
          </text>
          <text x={s.x} y={s.labelY + 15} className="orbit-label-about" style={{ fill: INK[s.mark] }}>
            {s.says}
            {s.more > 0 ? ` · ${s.more} more inside` : ''}
          </text>
        </g>
      </g>
    );
  };

  return (
    <div ref={boxRef} className="cosmic-canvas absolute inset-0 z-10 overflow-hidden select-none" data-testid="universe-view">
      <svg
        width={size.width}
        height={size.height}
        viewBox={`0 0 ${size.width} ${size.height}`}
        className="orbit-enter absolute inset-0 h-full w-full"
        role="group"
        aria-label={`${root.label}: ${systems.length} projects`}
      >
        <CosmicDefs />
        <defs>
          <radialGradient id="uni-sun" cx=".38" cy=".36" r=".78">
            <stop offset="0" stopColor="#FFE3D3" />
            <stop offset=".38" stopColor="#ECA084" />
            <stop offset="1" stopColor="#B4532F" />
          </radialGradient>
          <radialGradient id="uni-land">
            <stop offset="0" stopColor="var(--accent)" stopOpacity=".13" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="uni-all">
            <stop offset="0" stopColor="#6E88AA" stopOpacity=".07" />
            <stop offset=".82" stopColor="#6E88AA" stopOpacity=".05" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity=".07" />
          </radialGradient>
        </defs>
        <CosmicStarfield width={size.width} height={size.height} count={190} seed={4242} />
        <g aria-hidden="true">
          <ellipse cx={edge.cx} cy={edge.cy} rx={edge.rx} ry={edge.ry} fill="url(#uni-all)" className="orbit-arc is-core" />
        </g>
        {systems.map(system)}
        {systems.flatMap((s) => s.planets.map((p) => planet(p)))}
        {drifting.map((p) => planet(p))}
      </svg>
      {systems.length === 0 && (
        <p className="font-editorial pointer-events-none absolute inset-x-0 top-1/3 text-center text-[19px] text-[var(--ink-secondary)]">
          No project yet. Add one on the left.
        </p>
      )}
    </div>
  );
}
