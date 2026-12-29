import { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { computeSkyLayout, type SkyChatEntry, type SkyConstellation, type StarTone } from '../engine/constellationLayout';
import { formatShortAge } from '../engine/workGraph';
import { CosmicDefs, CosmicStarfield, miniHexPath, truncateLabel } from './CosmicDefs';

export interface InboxConstellationProps {
  chats: readonly SkyChatEntry[];
  pickedChatId: string | null;
  room: { left: number; top: number; right: number; bottom: number };
  onOpenChat: (chatId: string, pastKey?: string) => void;
}

type SkyFilter = 'all' | 'active' | 'constellations';

const TONE_COLOR: Record<StarTone, string> = {
  live: '#FFFFFF',
  attn: '#E89273',
  bad: '#E06C65',
  done: '#87CEAB',
  calm: '#D8D7CE',
};

const TONE_HALO: Record<StarTone, string> = {
  live: 'url(#cos-halo-live)',
  attn: 'url(#cos-halo-warm)',
  bad: 'url(#cos-halo-bad)',
  done: 'url(#cos-halo-done)',
  calm: 'url(#cos-halo-calm)',
};

function breakdownLabel(c: SkyConstellation): string {
  const parts: string[] = [];
  if (c.breakdown.files) parts.push(`${c.breakdown.files} file${c.breakdown.files === 1 ? '' : 's'}`);
  if (c.breakdown.diffs) parts.push(`${c.breakdown.diffs} diff${c.breakdown.diffs === 1 ? '' : 's'}`);
  if (c.breakdown.checks) parts.push(`${c.breakdown.checks} check${c.breakdown.checks === 1 ? '' : 's'}`);
  if (c.breakdown.subchats) parts.push(`${c.breakdown.subchats} sub-chat${c.breakdown.subchats === 1 ? '' : 's'}`);
  if (c.breakdown.outputs) parts.push(`${c.breakdown.outputs} repl${c.breakdown.outputs === 1 ? 'y' : 'ies'}`);
  return parts.join(' · ') || '1 star · quick note';
}

export function InboxConstellation({ chats, pickedChatId, room, onOpenChat }: InboxConstellationProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 740 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [filter, setFilter] = useState<SkyFilter>('all');

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 120 && r.height > 120) setSize({ width: Math.round(r.width), height: Math.round(r.height) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const filtered = useMemo(() => {
    if (filter === 'all') return chats;
    const full = computeSkyLayout(chats, size.width, size.height, room);
    if (filter === 'active') {
      const ids = new Set(full.constellations.filter((c) => c.tone === 'live' || c.tone === 'attn' || c.tone === 'bad').map((c) => c.node.id));
      return chats.filter((e) => ids.has(e.node.id));
    }
    const ids = new Set(full.constellations.filter((c) => c.isConstellation).map((c) => c.node.id));
    return chats.filter((e) => ids.has(e.node.id));
  }, [chats, filter, room, size.height, size.width]);

  const sky = useMemo(
    () => computeSkyLayout(filtered, size.width, size.height, room),
    [filtered, room, size.height, size.width]
  );

  const totalSummary = useMemo(
    () => (filter === 'all' ? sky.summary : computeSkyLayout(chats, size.width, size.height, room).summary),
    [chats, filter, room, size.height, size.width, sky.summary]
  );

  const hovered = hoveredId ? sky.constellations.find((c) => c.node.id === hoveredId) ?? null : null;
  const connectedIds = useMemo(() => {
    if (!hoveredId) return new Set<string>();
    const set = new Set<string>([hoveredId]);
    for (const b of sky.bridges) {
      if (b.fromId === hoveredId) set.add(b.toId);
      if (b.toId === hoveredId) set.add(b.fromId);
    }
    return set;
  }, [hoveredId, sky.bridges]);

  return (
    <div
      ref={boxRef}
      className="cosmic-canvas sky-map absolute inset-0 z-10 overflow-hidden select-none"
      data-testid="inbox-constellation"
    >
      <svg
        width={sky.width}
        height={sky.height}
        viewBox={`0 0 ${sky.width} ${sky.height}`}
        className="orbit-enter absolute inset-0 h-full w-full"
        role="img"
        aria-label="Inbox constellation sky"
      >
        <CosmicDefs />
        <CosmicStarfield width={sky.width} height={sky.height} count={180} seed={90210} />

        {/* Sky bridges between related constellations */}
        <g aria-hidden="true">
          {sky.bridges.map((b) => {
            const lit = hoveredId !== null && (b.fromId === hoveredId || b.toId === hoveredId);
            if (!lit && hoveredId !== null) return null;
            return (
              <line
                key={b.id}
                x1={b.x1.toFixed(1)}
                y1={b.y1.toFixed(1)}
                x2={b.x2.toFixed(1)}
                y2={b.y2.toFixed(1)}
                className={lit ? 'sky-bridge is-lit' : 'sky-bridge'}
              />
            );
          })}
        </g>

        {/* Constellations */}
        {sky.constellations.map((c) => {
          const isHovered = hoveredId === c.node.id;
          const isPicked = pickedChatId === c.node.id;
          const isDim = hoveredId !== null && !connectedIds.has(c.node.id);
          const color = TONE_COLOR[c.tone];
          const anchor = c.stars[0];
          const haloR = (c.tier === 3 ? 38 : c.tier === 2 ? 26 : 16) * (isHovered || isPicked ? 1.28 : 1);

          return (
            <g
              key={c.node.id}
              role="button"
              tabIndex={0}
              data-testid={`sky-star-${c.node.id}`}
              aria-label={`Open ${c.title} (${breakdownLabel(c)})`}
              className={`sky-constellation${isHovered || isPicked ? ' is-lit' : ''}${isDim ? ' is-dim' : ''}`}
              onMouseEnter={() => setHoveredId(c.node.id)}
              onMouseLeave={() => setHoveredId((cur) => (cur === c.node.id ? null : cur))}
              onClick={() => onOpenChat(c.node.id, c.pastKey)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenChat(c.node.id, c.pastKey);
                }
              }}
            >
              <circle cx={c.cx} cy={c.cy} r={Math.max(24, c.spread * 0.78)} fill="transparent" />

              {c.isConstellation && (
                <circle
                  cx={anchor.x}
                  cy={anchor.y}
                  r={c.spread * 0.85}
                  fill={TONE_HALO[c.tone]}
                  opacity={isHovered || isPicked ? 0.42 : 0.18}
                />
              )}

              {c.lines.map((l, i) => (
                <line
                  key={i}
                  x1={l.x1.toFixed(1)}
                  y1={l.y1.toFixed(1)}
                  x2={l.x2.toFixed(1)}
                  y2={l.y2.toFixed(1)}
                  className={isHovered || isPicked ? 'sky-line is-lit' : 'sky-line'}
                />
              ))}

              <circle
                cx={anchor.x}
                cy={anchor.y}
                r={haloR}
                fill={TONE_HALO[c.tone]}
                className={c.tone === 'live' ? 'orbit-pulse' : undefined}
              />

              {c.tier === 3 && (
                <g transform={`translate(${anchor.x.toFixed(1)} ${anchor.y.toFixed(1)})`} aria-hidden="true" opacity={isHovered ? 0.92 : 0.62}>
                  <line x1={-16} y1={0} x2={16} y2={0} stroke={color} strokeWidth={0.9} strokeOpacity={0.75} />
                  <line x1={0} y1={-16} x2={0} y2={16} stroke={color} strokeWidth={0.9} strokeOpacity={0.75} />
                </g>
              )}

              {/* Artifact nodes: Files/Diffs = crisp mini hexagons | Sub-chats/Checks = glowing orbs */}
              {c.stars.slice(1).map((s) => (
                <g key={s.id}>
                  <circle cx={s.x} cy={s.y} r={s.r * 2.8} fill={TONE_HALO[s.kind === 'subchat' ? 'attn' : s.kind === 'check' ? 'done' : 'calm']} opacity={isHovered ? 0.72 : 0.42} />
                  {s.kind === 'file' || s.kind === 'diff' ? (
                    <path
                      d={miniHexPath(s.x, s.y, s.r * 1.38)}
                      fill={s.kind === 'diff' ? '#FFE4B5' : '#F2F1EA'}
                      stroke="#121211"
                      strokeWidth={0.6}
                    />
                  ) : (
                    <circle
                      cx={s.x}
                      cy={s.y}
                      r={s.r}
                      fill={s.kind === 'subchat' ? '#F0A286' : s.kind === 'check' ? '#8DD3AF' : '#F2F1EA'}
                    />
                  )}
                </g>
              ))}

              <circle cx={anchor.x} cy={anchor.y} r={anchor.r} fill={color} />
              {(isPicked || isHovered) && (
                <circle cx={anchor.x} cy={anchor.y} r={anchor.r + 7} className="sky-select-ring" />
              )}

              <text
                x={anchor.x}
                y={anchor.y + anchor.r + 16}
                className={c.tier === 3 ? 'sky-label-major' : c.tier === 2 ? 'sky-label-mid' : 'sky-label-minor'}
              >
                {truncateLabel(c.title, c.tier === 3 ? 28 : 22)}
              </text>
              {(c.isConstellation || isHovered) && (
                <text x={anchor.x} y={anchor.y + anchor.r + 29} className="sky-label-meta">
                  {c.artifactCount > 0 ? `${c.artifactCount} artifact${c.artifactCount === 1 ? '' : 's'} · ` : ''}
                  {formatShortAge(c.node.updatedMinutesAgo)}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {/* Calm top-center Inbox header */}
      <header
        style={{ top: Math.max(46, room.top - 2) }}
        className="pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center px-6 text-center"
      >
        <h1 className="sky-title">Inbox</h1>
        <p className="mt-0.5 text-[12px] text-[var(--muted)]">
          {totalSummary.total === 0
            ? 'Clear sky — start a note or task below to light a star'
            : `${totalSummary.total} chat${totalSummary.total === 1 ? '' : 's'} · ${totalSummary.constellations} constellation${totalSummary.constellations === 1 ? '' : 's'}${totalSummary.active > 0 ? ` · ${totalSummary.active} active` : ''}`}
        </p>
      </header>

      {/* Consistent bottom-right filter pill (matches ChatOrbitView exactly — keeps top bar spotless!) */}
      {totalSummary.total > 0 && (
        <div
          style={{ right: room.right, bottom: room.bottom + 14 }}
          className="absolute z-20 flex items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--bg)]/78 p-0.5 text-[11px] backdrop-blur-md"
        >
          {(
            [
              ['all', `All ${totalSummary.total}`],
              ['constellations', `Constellations ${totalSummary.constellations}`],
              ...(totalSummary.active > 0 ? ([['active', `Active ${totalSummary.active}`]] as const) : []),
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`rounded-full px-2.5 py-0.5 transition-colors cursor-pointer ${
                filter === id ? 'bg-[var(--accent-subtle)] text-[var(--ink)]' : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {sky.constellations.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6">
          <div className="flex flex-col items-center gap-2 text-center opacity-75">
            <Sparkles className="h-5 w-5 text-[var(--accent)]" />
            <p className="font-editorial text-[19px] text-[var(--ink-secondary)]">
              {filter === 'all' ? 'Every note starts as a single star.' : 'No stars match this filter.'}
            </p>
          </div>
        </div>
      )}

      {hovered && (
        <div
          style={{
            left: Math.min(sky.width - 268 - room.right, Math.max(room.left + 12, hovered.cx + Math.min(82, hovered.spread * 0.5) + 18)),
            top: Math.min(sky.height - 170 - room.bottom, Math.max(room.top + 12, hovered.cy - 34)),
          }}
          className="orbit-hover-card pointer-events-none absolute z-30 w-[256px] rounded-[12px] border border-[var(--border)] bg-[var(--bg)]/94 p-3 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <span className="text-[12.5px] font-semibold leading-snug text-[var(--ink)]">{hovered.title}</span>
            <span className="shrink-0 text-[10.5px] text-[var(--muted)]">{formatShortAge(hovered.node.updatedMinutesAgo)}</span>
          </div>
          <p className="mt-1 text-[11px] text-[var(--accent)]">{breakdownLabel(hovered)}</p>
          {hovered.artifacts.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1 border-t border-[var(--border)] pt-2">
              {hovered.artifacts.slice(0, 6).map((a) => (
                <span
                  key={a.id}
                  className="max-w-[116px] truncate rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-secondary)]"
                >
                  {a.label}
                </span>
              ))}
              {hovered.artifacts.length > 6 && (
                <span className="px-1 py-0.5 text-[10px] text-[var(--muted)]">+{hovered.artifacts.length - 6}</span>
              )}
            </div>
          )}
          <p className="mt-2 text-[10.5px] text-[var(--muted)]">Click star to open chat</p>
        </div>
      )}
    </div>
  );
}
