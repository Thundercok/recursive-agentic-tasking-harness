import { useEffect, useMemo, useRef, useState } from 'react';
import { FolderGit2, MessageSquarePlus } from 'lucide-react';
import { computeChatOrbitLayout, type ChatOrbTone, type ChatOrbitInput, type ChatPlanet } from '../engine/chatOrbitLayout';
import { formatShortAge } from '../engine/workGraph';
import { CosmicDefs, CosmicStarfield, miniHexPath, truncateLabel } from './CosmicDefs';

export interface ChatOrbitViewProps {
  project: string;
  chats: readonly ChatOrbitInput[];
  pickedChatId: string | null;
  room: { left: number; top: number; right: number; bottom: number };
  onOpenChat: (chatId: string, pastKey?: string) => void;
  /** Optional shortcut inside the right Core semicircle to jump straight to the Files (HexMap) view. */
  onOpenFiles?: () => void;
}

type ChatFilter = 'all' | 'active' | 'done';

const TONE_FILL: Record<ChatOrbTone, string> = {
  live: 'url(#cos-sphere-live)',
  attn: 'url(#cos-sphere-warm)',
  bad: 'url(#cos-sphere-bad)',
  done: 'url(#cos-sphere-done)',
  calm: 'url(#cos-sphere-calm)',
};

const TONE_HALO: Record<ChatOrbTone, string> = {
  live: 'url(#cos-halo-live)',
  attn: 'url(#cos-halo-warm)',
  bad: 'url(#cos-halo-bad)',
  done: 'url(#cos-halo-done)',
  calm: 'url(#cos-halo-calm)',
};

const LOOP_STROKE = {
  ok: 'var(--ok)',
  bad: 'var(--danger)',
  now: 'var(--ink)',
};

const RING_LABEL: Record<'active' | 'recent' | 'earlier', string> = {
  active: 'ACTIVE',
  recent: 'RECENT',
  earlier: 'EARLIER',
};

export function ChatOrbitView({ project, chats, pickedChatId, room, onOpenChat, onOpenFiles }: ChatOrbitViewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 740 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ChatFilter>('all');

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

  const filteredChats = useMemo(() => {
    if (filter === 'all') return chats;
    if (filter === 'active') {
      return chats.filter(({ node }) => ['running', 'queued', 'needs_you', 'red'].includes(node.status));
    }
    return chats.filter(({ node }) => node.status === 'done' || node.status === 'proven');
  }, [chats, filter]);

  const totalCounts = useMemo(() => {
    let active = 0;
    let done = 0;
    for (const { node } of chats) {
      if (['running', 'queued', 'needs_you', 'red'].includes(node.status)) active++;
      else if (node.status === 'done' || node.status === 'proven') done++;
    }
    return { total: chats.length, active, done };
  }, [chats]);

  const layout = useMemo(
    () => computeChatOrbitLayout(project, filteredChats, size.width, size.height, room),
    [filteredChats, project, room, size.height, size.width]
  );

  const { core } = layout;
  const textX = layout.width - room.right - 26;
  const titleLineH = 29;
  const titleY = core.cy - (core.titleLines.length * titleLineH) / 2 - 14;

  // Ambient guide arcs keep empty/sparse projects feeling composed like an astronomical chart
  const guideRadii = useMemo(() => {
    if (layout.arcs.length >= 2) return [];
    const span = Math.max(220, core.edgeX - (room.left + 120));
    return [
      { id: 'guide-1', radius: core.r + span * 0.22, label: 'ACTIVE' },
      { id: 'guide-2', radius: core.r + span * 0.56, label: 'RECENT' },
    ];
  }, [core.edgeX, core.r, layout.arcs.length, room.left]);

  const hovered = hoveredId ? layout.planets.find((p) => p.node.id === hoveredId) ?? null : null;
  const connected = useMemo(() => {
    const s = new Set<string>();
    if (!hoveredId) return s;
    s.add(hoveredId);
    for (const l of layout.links) {
      if (l.fromId === hoveredId) s.add(l.toId);
      if (l.toId === hoveredId) s.add(l.fromId);
    }
    return s;
  }, [hoveredId, layout.links]);

  return (
    <div ref={boxRef} className="cosmic-canvas absolute inset-0 z-10 overflow-hidden select-none" data-testid="chat-orbit-view">
      <svg
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="orbit-enter absolute inset-0 h-full w-full"
        role="img"
        aria-label={`Chats in ${project}`}
      >
        <CosmicDefs />
        <CosmicStarfield width={layout.width} height={layout.height} count={150} seed={7331} />

        {/* Orbital arcs with quiet astronomical labels */}
        <g aria-hidden="true">
          {guideRadii.map((g) => (
            <g key={g.id}>
              <circle cx={core.cx} cy={core.cy} r={g.radius} className="orbit-arc is-guide" />
              <text
                x={core.cx - Math.sqrt(Math.max(0, g.radius * g.radius - (core.cy - (room.top + 68)) ** 2))}
                y={room.top + 60}
                className="orbit-arc-label"
              >
                {g.label}
              </text>
            </g>
          ))}
          {layout.arcs.map((arc) => {
            const labelY = Math.max(room.top + 58, 72);
            const lx = core.cx - Math.sqrt(Math.max(0, arc.radius * arc.radius - (core.cy - labelY) ** 2));
            return (
              <g key={arc.id}>
                <circle cx={core.cx} cy={core.cy} r={arc.radius} className={`orbit-arc${arc.kind === 'active' ? ' is-core' : ''}`} />
                {lx > room.left + 32 && lx < core.edgeX - 32 && (
                  <text x={lx} y={labelY - 8} className="orbit-arc-label">
                    {RING_LABEL[arc.kind]}
                  </text>
                )}
              </g>
            );
          })}
        </g>

        {/* Real chat-to-chat links: parent->subchat always softly visible; shared-file links illuminate on hover */}
        <g aria-hidden="true">
          {layout.links.map((l) => {
            const lit = hoveredId !== null && (l.fromId === hoveredId || l.toId === hoveredId);
            if (l.kind === 'file' && !lit) return null;
            return (
              <path
                key={l.id}
                d={`M${l.x1.toFixed(1)} ${l.y1.toFixed(1)} Q${l.cx.toFixed(1)} ${l.cy.toFixed(1)} ${l.x2.toFixed(1)} ${l.y2.toFixed(1)}`}
                strokeWidth={lit ? 1.8 : 1.05}
                className={lit ? 'orbit-edge is-out' : 'orbit-edge is-rest'}
              />
            );
          })}
        </g>

        {/* Right giant Core semicircle — Project identity + live chat summary */}
        <g className={onOpenFiles ? 'cursor-pointer' : undefined} onClick={onOpenFiles}>
          <circle cx={core.cx} cy={core.cy} r={core.r * 1.44} fill="url(#cos-halo-warm)" opacity=".42" aria-hidden="true" />
          <circle cx={core.cx} cy={core.cy} r={core.r} fill="url(#cos-sun)" />
          <text x={textX} y={titleY - 26} className="orbit-sun-back">
            CHATS
          </text>
          {core.titleLines.map((line, i) => (
            <text key={i} x={textX} y={titleY + i * titleLineH} className="orbit-sun-title">
              {line}
            </text>
          ))}
          <text x={textX} y={titleY + core.titleLines.length * titleLineH + 10} className="orbit-sun-about">
            {core.statsLine}
          </text>
          {onOpenFiles && (
            <text x={textX} y={titleY + core.titleLines.length * titleLineH + 34} className="orbit-sun-meta">
              Open Files map →
            </text>
          )}
        </g>

        {/* Every planet IS a chat */}
        {layout.planets.map((p: ChatPlanet) => {
          const isPicked = pickedChatId === p.node.id;
          const isHovered = hoveredId === p.node.id;
          const isDim = hoveredId !== null && !connected.has(p.node.id);
          const isLive = p.tone === 'live';
          const ringPad = 6 + p.loop.length * 6;
          const labelY = p.r + ringPad + 14;

          return (
            <g
              key={p.node.id}
              transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
              className={`orbit-body${isDim ? ' is-dim' : ''}`}
              role="button"
              tabIndex={0}
              data-testid={`chat-planet-${p.node.id}`}
              aria-label={`Open chat ${p.title} (${p.statusText})`}
              onMouseEnter={() => setHoveredId(p.node.id)}
              onMouseLeave={() => setHoveredId((cur) => (cur === p.node.id ? null : cur))}
              onClick={() => onOpenChat(p.node.id, p.pastKey)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenChat(p.node.id, p.pastKey);
                }
              }}
            >
              {/* Atmospheric glow */}
              <circle r={p.r * (isHovered || isPicked ? 2.7 : 2.3)} fill={TONE_HALO[p.tone]} className={isLive ? 'orbit-pulse' : undefined} />

              {/* Concentric round progress rings */}
              {p.loop.map((step, i) => {
                const rq = p.r + 7 + i * 6;
                const C = 2 * Math.PI * rq;
                const frac = step === 'now' ? 0.62 : 1;
                const tipA = -Math.PI / 2 + frac * 2 * Math.PI;
                return (
                  <g key={i} aria-hidden="true">
                    <circle r={rq} className="orbit-loop-track" />
                    <circle
                      r={rq}
                      fill="none"
                      stroke={LOOP_STROKE[step]}
                      strokeWidth={2.4}
                      strokeLinecap="round"
                      strokeDasharray={`${(C * frac).toFixed(1)} ${C.toFixed(1)}`}
                      transform="rotate(-90)"
                    />
                    {step === 'now' && (
                      <circle cx={(rq * Math.cos(tipA)).toFixed(1)} cy={(rq * Math.sin(tipA)).toFixed(1)} r={3.5} fill="var(--ink)" />
                    )}
                  </g>
                );
              })}

              {(isPicked || isHovered) && <circle r={p.r + ringPad + 4} className="orbit-ring-select" />}

              {/* Chat planet sphere */}
              <circle r={p.r} fill={TONE_FILL[p.tone]} />

              {/* Tiny hexagon badge on the rim showing how many real files this chat touched */}
              {p.fileCount > 0 && (
                <g transform={`translate(${(p.r * 0.82).toFixed(1)} ${(-p.r * 0.74).toFixed(1)})`} aria-hidden="true">
                  <path d={miniHexPath(0, 0, 10)} className="orbit-file-hex-badge" />
                  <text y={3.5} className="orbit-chat-badge-text">
                    {p.fileCount > 9 ? '9+' : p.fileCount}
                  </text>
                </g>
              )}

              {/* Title + status + age */}
              {p.labelLines.map((line, i) => (
                <text key={i} y={labelY + i * 15} className="orbit-label-main">
                  {line}
                </text>
              ))}
              <text
                y={labelY + p.labelLines.length * 15 + 1}
                className="orbit-label-about"
                style={p.tone === 'attn' ? { fill: 'var(--accent)' } : p.tone === 'done' ? { fill: 'var(--ok)' } : p.tone === 'bad' ? { fill: 'var(--danger)' } : undefined}
              >
                {p.statusText}
              </text>
              <text y={labelY + p.labelLines.length * 15 + 14} className="orbit-label-age">
                {formatShortAge(p.node.updatedMinutesAgo)}
              </text>
            </g>
          );
        })}
      </svg>

      {/* Calm bottom-right filter pill (keeps top-right header spotless and 1 row!) */}
      {totalCounts.total > 0 && (
        <div
          style={{ right: room.right, bottom: room.bottom + 14 }}
          className="absolute z-20 flex items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--bg)]/78 p-0.5 text-[11px] backdrop-blur-md"
        >
          {(
            [
              ['all', `All ${totalCounts.total}`],
              ...(totalCounts.active > 0 ? ([['active', `Active ${totalCounts.active}`]] as const) : []),
              ...(totalCounts.done > 0 ? ([['done', `Done ${totalCounts.done}`]] as const) : []),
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

      {/* Calm empty state when this project has zero chats matching filter */}
      {layout.planets.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center pr-[18%]">
          <div className="flex flex-col items-center gap-2 text-center opacity-80">
            <MessageSquarePlus className="h-5 w-5 text-[var(--accent)]" />
            <p className="font-editorial text-[19px] text-[var(--ink-secondary)]">
              {totalCounts.total === 0 ? `No chats in ${project} yet.` : 'No chats match this filter.'}
            </p>
            <p className="text-[12px] text-[var(--muted)]">
              {totalCounts.total === 0 ? 'Describe a task below to launch the first planet.' : 'Switch back to All to view every chat.'}
            </p>
          </div>
        </div>
      )}

      {/* Floating glass hover card showing summary + exact touched files */}
      {hovered && (
        <div
          style={{
            left: Math.min(layout.width - 284 - room.right, Math.max(room.left + 12, hovered.x + hovered.r + 28)),
            top: Math.min(layout.height - 170 - room.bottom, Math.max(room.top + 12, hovered.y - 36)),
          }}
          className="orbit-hover-card pointer-events-none absolute z-30 w-[268px] rounded-[12px] border border-[var(--border)] bg-[var(--bg)]/94 p-3 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <span className="text-[12.5px] font-semibold leading-snug text-[var(--ink)]">{hovered.title}</span>
            <span className="shrink-0 text-[10.5px] text-[var(--muted)]">{formatShortAge(hovered.node.updatedMinutesAgo)}</span>
          </div>
          <p
            className="mt-0.5 text-[11px] font-medium"
            style={hovered.tone === 'attn' ? { color: 'var(--accent)' } : hovered.tone === 'done' ? { color: 'var(--ok)' } : hovered.tone === 'bad' ? { color: 'var(--danger)' } : { color: 'var(--muted)' }}
          >
            {hovered.statusText}
          </p>
          {hovered.node.summary && (
            <p className="mt-1.5 line-clamp-3 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">{hovered.node.summary}</p>
          )}
          {hovered.node.files.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1 border-t border-[var(--border)] pt-2">
              {hovered.node.files.slice(0, 4).map((f) => (
                <span
                  key={f.path}
                  className="inline-flex max-w-[120px] items-center gap-1 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-secondary)]"
                >
                  <FolderGit2 className="h-2.5 w-2.5 shrink-0 text-[var(--accent)]" />
                  <span className="truncate">{truncateLabel(f.path.slice(f.path.lastIndexOf('/') + 1), 16)}</span>
                </span>
              ))}
              {hovered.node.files.length > 4 && (
                <span className="px-1 py-0.5 text-[10px] text-[var(--muted)]">+{hovered.node.files.length - 4}</span>
              )}
            </div>
          )}
          <p className="mt-2 text-[10.5px] text-[var(--muted)]">Click planet to open chat</p>
        </div>
      )}
    </div>
  );
}
