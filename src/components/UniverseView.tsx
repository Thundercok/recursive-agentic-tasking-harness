import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { markWithInside, type ChatMark, type TreeItem } from '../engine/chatTree';
import { buildPlanetWrapRing, type RingStepState } from '../engine/planetRingGeometry';
import { computeUniverseLayout, NAME_CHARS, pressingFirst, type UniverseBody, type UniversePlanet, type UniverseRoom } from '../engine/universeLayout';
import { formatShortAge } from '../engine/workGraph';
import { CosmicDefs, CosmicStarfield, truncateLabel } from './CosmicDefs';

const TONE: Record<ChatMark, 'warm' | 'live' | 'bad' | 'done'> = { waiting: 'warm', running: 'live', failed: 'bad', '': 'done' };
const SAYS: Record<ChatMark, string> = { waiting: 'needs you', running: 'running', failed: 'failed', '': 'done' };
const INK: Record<ChatMark, string> = { waiting: 'var(--accent)', running: 'var(--ink)', failed: 'var(--danger)', '': 'var(--ink-secondary)' };
const PIECE: Record<RingStepState, string> = { ok: 'var(--ok)', bad: 'var(--danger)', now: 'var(--ink)', attn: 'var(--accent)' };
const turned = (key: string) => `turned-${key.replace(/[^\w-]/g, '_')}`;
const CARD = { width: 286, height: 236 };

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

/** Projects: everything there is, as one solar system. Each project is a planet one can enter. */
export const UniverseView = memo(function UniverseView({
  root,
  room,
  onEnter,
  onOpenChat,
  onOpenFiles,
  onMenu,
  menuOpen = false,
}: {
  root: TreeItem;
  room: UniverseRoom;
  onEnter: (project: TreeItem) => void;
  onOpenChat: (chat: TreeItem) => void;
  onOpenFiles: (project: TreeItem) => void;
  onMenu: (e: MouseEvent, item: TreeItem) => void;
  menuOpen?: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 740 });
  const [pointed, setPointed] = useState<string | null>(null);
  const leaving = useRef<number | null>(null);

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
    return () => {
      watch.disconnect();
      if (leaving.current) window.clearTimeout(leaving.current);
    };
  }, []);

  const { sun, says, arcs, planets, own } = useMemo(() => computeUniverseLayout(root, size.width, size.height, room), [root, room, size.height, size.width]);

  const stay = () => {
    if (leaving.current) window.clearTimeout(leaving.current);
    leaving.current = null;
  };
  // Some time to get from the planet to its card
  const leave = () => {
    stay();
    leaving.current = window.setTimeout(() => setPointed(null), 180);
  };
  const point = (key: string) => ({
    onMouseEnter: () => {
      stay();
      setPointed(key);
    },
    onMouseLeave: leave,
    onFocus: () => {
      stay();
      setPointed(key);
    },
    onBlur: leave,
  });

  const planet = (p: UniversePlanet) => {
    const lit = pointed === p.item.key;
    const ring = buildPlanetWrapRing(p.r, p.ring, { round: 1, needsYou: p.mark === 'waiting', tiltDeg: -17 });
    return (
      <g
        key={p.item.key}
        transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
        data-testid={`universe-system-${p.item.repoId}`}
        className={`orbit-body${pointed && !lit ? ' is-dim' : ''}${lit ? ' is-lit' : ''}`}
        aria-label={`Enter ${p.item.label} (${p.says})`}
        onContextMenu={(e) => onMenu(e, p.item)}
        {...point(p.item.key)}
        {...button(() => onEnter(p.item))}
      >
        <circle r={p.r * (lit ? 2.5 : 2.05)} fill={`url(#cos-halo-${TONE[p.mark]})`} className={p.mark === 'running' ? 'orbit-pulse' : undefined} />
        <g aria-hidden="true">
          <path d={ring.backTrackPath} className="orbit-wrap-track is-back" />
          {ring.segments.map((s) => s.backPath && <path key={s.index} d={s.backPath} fill="none" stroke={PIECE[s.state]} strokeWidth={2} strokeLinecap="round" strokeOpacity={0.62} />)}
        </g>
        <circle r={p.r} fill={`url(#${turned(p.item.key)})`} />
        <g aria-hidden="true">
          <path d={ring.frontTrackPath} className="orbit-wrap-track" />
          {ring.segments.map((s) => s.frontPath && <path key={s.index} d={s.frontPath} fill="none" stroke={PIECE[s.state]} strokeWidth={2.2} strokeLinecap="round" />)}
        </g>
        <text y={p.r + 24} className="orbit-label-main" style={{ fontSize: 14 }}>
          {truncateLabel(p.item.label, lit || (planets.length <= 3 && size.width > 1000) ? 36 : NAME_CHARS)}
        </text>
        <text y={p.r + 40} className="orbit-label-about" style={{ fill: INK[p.mark] }}>
          {p.says}
        </text>
      </g>
    );
  };

  const small = (b: UniverseBody) => {
    const lit = pointed === b.item.key;
    return (
      <g
        key={b.item.key}
        transform={`translate(${b.x.toFixed(1)} ${b.y.toFixed(1)})`}
        className={`orbit-body${pointed && !lit ? ' is-dim' : ''}`}
        aria-label={`Open chat ${b.item.label} (${SAYS[b.mark]})`}
        data-testid={`universe-planet-${b.item.node?.id}`}
        onContextMenu={(e) => onMenu(e, b.item)}
        {...point(b.item.key)}
        {...button(() => onOpenChat(b.item))}
      >
        <circle r={16} fill="transparent" />
        <circle r={b.r * 2.4} fill={`url(#cos-halo-${TONE[b.mark]})`} opacity={b.mark || lit ? 1 : 0.55} className={b.mark === 'running' ? 'orbit-pulse' : undefined} />
        <circle r={b.r} fill={`url(#${turned(b.item.key)})`} />
        <text x={b.r + 10} y={-1} className="orbit-label-moon" style={{ textAnchor: 'start' }}>
          {truncateLabel(b.item.label, lit ? 44 : 20)}
        </text>
        <text x={b.r + 10} y={13} className="orbit-label-about" style={{ textAnchor: 'start', fill: INK[b.mark] }}>
          {SAYS[b.mark]}
        </text>
      </g>
    );
  };

  const open = menuOpen ? undefined : planets.find((p) => p.item.key === pointed);
  const textX = size.width - room.right - 26;

  return (
    <div ref={boxRef} className="cosmic-canvas absolute inset-0 z-10 overflow-hidden select-none" data-testid="universe-view">
      <svg width={size.width} height={size.height} viewBox={`0 0 ${size.width} ${size.height}`} className="orbit-enter absolute inset-0 h-full w-full" role="group" aria-label={`${root.label}: ${planets.length} projects`}>
        <CosmicDefs />
        <defs>
          {/* The bright side of everything faces the sun */}
          {[...planets, ...own].map((p) => {
            const [dx, dy] = [sun.cx - p.x, sun.cy - p.y];
            const far = Math.hypot(dx, dy) || 1;
            return <radialGradient key={p.item.key} id={turned(p.item.key)} href={`#cos-sphere-${TONE[p.mark]}`} cx={(0.5 + (dx / far) * 0.24).toFixed(3)} cy={(0.5 + (dy / far) * 0.24).toFixed(3)} r=".84" />;
          })}
        </defs>
        <CosmicStarfield width={size.width} height={size.height} count={160} seed={4201} />
        <g aria-hidden="true">
          {arcs.map((r) => (
            <circle key={r} cx={sun.cx} cy={sun.cy} r={r} className="orbit-arc" />
          ))}
        </g>
        <g data-testid="universe-sun">
          <circle cx={sun.cx} cy={sun.cy} r={sun.r * 1.44} fill="url(#cos-halo-warm)" opacity=".42" />
          <circle cx={sun.cx} cy={sun.cy} r={sun.r} fill="url(#cos-sun)" />
          <text x={textX} y={sun.cy - 6} className="orbit-sun-title">
            {root.label}
          </text>
          {says.map((line, i) => (
            <text key={line} x={textX} y={sun.cy + 20 + i * 16} className="orbit-sun-about">
              {line}
            </text>
          ))}
        </g>
        {planets.map(planet)}
        {own.map(small)}
      </svg>

      {open && (
        <div
          data-testid="project-planet-card"
          onMouseEnter={stay}
          onMouseLeave={leave}
          onFocus={stay}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) leave();
          }}
          style={{
            left: open.x + open.r * 1.9 + 18 + CARD.width < sun.edgeX ? open.x + open.r * 1.9 + 18 : Math.max(room.left, open.x - open.r * 1.9 - 18 - CARD.width),
            top: Math.max(room.top + 12, Math.min(size.height - room.bottom - CARD.height, open.y - 70)),
            width: CARD.width,
          }}
          className="orbit-hover-card absolute z-30 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 text-[12.5px] shadow-xl"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate font-semibold text-[var(--ink)]" title={open.item.label}>
              {open.item.label}
            </span>
            <span className="shrink-0 text-[11px] tabular-nums text-[var(--muted)]">
              {open.item.inside.length} chat{open.item.inside.length === 1 ? '' : 's'}
            </span>
          </div>
          {open.item.inside.length > 0 && (
            <div className="mt-2 border-t border-[var(--border)] pt-1.5">
              {pressingFirst(open.item.inside)
                .slice(0, 4)
                .map((c) => {
                  const mark = markWithInside(c);
                  return (
                    <button key={c.key} type="button" onClick={() => onOpenChat(c)} className="flex w-full items-center justify-between gap-2 rounded-[6px] px-1.5 py-1 text-left hover:bg-[var(--bg-hover)] cursor-pointer">
                      <span className="truncate text-[var(--ink)]">{c.label}</span>
                      <span className="shrink-0 text-[11px] tabular-nums" style={{ color: INK[mark] }}>
                        {mark ? SAYS[mark] : c.node ? formatShortAge(c.node.updatedMinutesAgo) : ''}
                      </span>
                    </button>
                  );
                })}
            </div>
          )}
          <div className="mt-2 flex items-center gap-1.5 border-t border-[var(--border)] pt-2.5">
            <button type="button" onClick={() => onEnter(open.item)} className="h-7 flex-1 rounded-[6px] bg-[var(--btn-primary)] px-2 font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer">
              Open project
            </button>
            <button type="button" onClick={() => onOpenFiles(open.item)} className="h-7 rounded-[6px] border border-[var(--border)] px-2.5 text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer">
              Files
            </button>
          </div>
        </div>
      )}

      {planets.length === 0 && (
        <p className="font-editorial pointer-events-none absolute inset-x-0 top-1/3 text-center text-[19px] text-[var(--ink-secondary)]">No project yet. Add one on the left.</p>
      )}
    </div>
  );
});
