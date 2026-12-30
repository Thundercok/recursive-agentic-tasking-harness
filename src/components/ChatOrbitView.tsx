import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  AlertTriangle,
  Columns2,
  FileCode2,
  FolderGit2,
  GitBranch,
  MessageSquare,
  MessageSquarePlus,
  Square,
} from 'lucide-react';
import {
  computeChatOrbitLayout,
  planetBodyRect,
  planetLabelRect,
  rectsOverlap,
  type ChatOrbTone,
  type ChatOrbitInput,
  type ChatPlanet,
} from '../engine/chatOrbitLayout';
import {
  buildChatFileMoons,
  buildCornerMiniMapLayout,
  resolveChatTerritoryIds,
} from '../engine/chatTerritoryBridge';
import { buildPlanetWrapRing, type RingStepState } from '../engine/planetRingGeometry';
import { agentName } from '../engine/turnSetup';
import { useProjectRepoGraph } from '../engine/useProjectRepoGraph';
import { formatShortAge, liesBack, type WorkNode } from '../engine/workGraph';
import { CosmicDefs, CosmicStarfield, miniHexPath, truncateLabel } from './CosmicDefs';

export interface ChatOrbitViewProps {
  project: string;
  version?: unknown;
  chats: readonly ChatOrbitInput[];
  pickedChatId: string | null;
  liveAvailable?: boolean;
  room: { left: number; top: number; right: number; bottom: number };
  onOpenChat: (chatId: string, pastKey?: string) => void;
  /** Right click on a chat: its own menu, not the map's. */
  onMenu: (e: MouseEvent, node: WorkNode, pastKey?: string) => void;
  /** A menu is open: the card of the chat under the pointer stays away. */
  menuOpen?: boolean;
  /** Optional shortcut inside the right Core semicircle to jump straight to the Files (HexMap) view. */
  onOpenFiles?: () => void;
  /** Jump directly to a specific territory (`partId`) inside Files (`HexMap`). */
  onOpenTerritory?: (partId: string) => void;
  /** Jump directly to a specific file inside Files (`HexMap`). */
  onOpenFile?: (filePath: string, partId?: string | null) => void;
  /** Opens a file directly in the slide-over Artifact Viewer. */
  onPreviewFile?: (filePath: string, node: WorkNode) => void;
  /** Forks a child sub-chat directly from the interactive planet popover. */
  onForkChat?: (node: WorkNode) => void;
  /** Stops a running chat directly from the interactive planet popover. */
  onStopChat?: (node: WorkNode) => void;
  /** Opens shared-file conflict resolver / branch comparison for a colliding file. */
  onResolveConflict?: (filePath: string) => void;
  /** True while dimmed behind an open split chat — hides floating chrome like the filter pill and mini-map. */
  dimmed?: boolean;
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

const RING_STEP_STROKE: Record<RingStepState, string> = {
  ok: 'var(--ok)',
  bad: 'var(--danger)',
  now: 'var(--ink)',
  attn: 'var(--accent)',
};

const MINI_MAP_W = 188;
const MINI_MAP_H = 114;

const RING_LABEL: Record<'active' | 'recent' | 'earlier', string> = {
  active: 'ACTIVE',
  recent: 'RECENT',
  earlier: 'EARLIER',
};

function labelCoords(p: ChatPlanet): {
  x: number;
  startY: number;
  anchor: 'middle' | 'start' | 'end';
} {
  const padY = Math.max(p.r, p.ringExtentY) + 15;
  const padX = Math.max(p.r, p.ringExtentX) + 13;
  const blockH = p.labelLines.length * 14 + 26;
  if (p.labelPlacement === 'left') {
    return { x: -padX, startY: -blockH / 2 + 12, anchor: 'end' };
  }
  if (p.labelPlacement === 'right') {
    return { x: padX, startY: -blockH / 2 + 12, anchor: 'start' };
  }
  if (p.labelPlacement === 'top') {
    return { x: 0, startY: -padY - blockH + 14, anchor: 'middle' };
  }
  return { x: 0, startY: padY, anchor: 'middle' };
}

export function ChatOrbitView({
  project,
  version,
  chats,
  pickedChatId,
  liveAvailable = true,
  room,
  onOpenChat,
  onMenu,
  menuOpen = false,
  onOpenFiles,
  onOpenTerritory,
  onOpenFile,
  onPreviewFile,
  onForkChat,
  onStopChat,
  onResolveConflict,
  dimmed = false,
}: ChatOrbitViewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const [size, setSize] = useState({ width: 1200, height: 740 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredMiniPartId, setHoveredMiniPartId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ChatFilter>('all');

  const graph = useProjectRepoGraph({
    project,
    version,
    chats,
    liveAvailable,
    explain: false,
  });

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
    return () => {
      ro.disconnect();
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
    };
  }, []);

  const cancelLeaveTimer = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const enterPlanet = (id: string) => {
    cancelLeaveTimer();
    setHoveredId(id);
  };

  const leavePlanet = (id: string) => {
    cancelLeaveTimer();
    // 180ms grace delay so the pointer can glide smoothly onto the interactive popover or file moons
    leaveTimerRef.current = window.setTimeout(() => {
      setHoveredId((cur) => (cur === id ? null : cur));
      leaveTimerRef.current = null;
    }, 180);
  };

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

  const miniMap = useMemo(() => buildCornerMiniMapLayout(graph, 188, 86), [graph]);
  // On a narrow screen it would lie on the chats, and the Files button is right above
  const showMiniMap = !dimmed && size.width >= 768 && miniMap.territories.length > 0;

  const layout = useMemo(
    () =>
      computeChatOrbitLayout(project, filteredChats, size.width, size.height, {
        ...room,
        corner: showMiniMap ? { width: MINI_MAP_W, height: MINI_MAP_H + 14 } : undefined,
      }),
    [filteredChats, project, room, showMiniMap, size.height, size.width]
  );

  const { core } = layout;
  const textX = layout.width - room.right - 26;
  const titleLineH = 29;
  const titleY = core.cy - (core.titleLines.length * titleLineH) / 2 - 14;

  const hovered = hoveredId ? layout.planets.find((p) => p.node.id === hoveredId) ?? null : null;
  const pickedPlanet = pickedChatId ? layout.planets.find((p) => p.node.id === pickedChatId) ?? null : null;
  const activePlanet = hovered ?? pickedPlanet;

  const activeTerritoryIds = useMemo(() => {
    if (!activePlanet) return new Set<string>();
    return new Set(resolveChatTerritoryIds(activePlanet.node, graph));
  }, [activePlanet, graph]);

  const activeFileMoons = useMemo(() => {
    if (!activePlanet || dimmed) return [];
    return buildChatFileMoons(activePlanet.node, graph, 6);
  }, [activePlanet, dimmed, graph]);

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

  const hoveredMiniTerritory = hoveredMiniPartId
    ? miniMap.territories.find((t) => t.partId === hoveredMiniPartId) ?? null
    : null;

  const activeTerritoryNames = useMemo(() => {
    if (activeTerritoryIds.size === 0) return [];
    return miniMap.territories.filter((t) => activeTerritoryIds.has(t.partId)).map((t) => t.label);
  }, [activeTerritoryIds, miniMap.territories]);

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
          {layout.arcs.map((arc) => {
            const labelY = room.top + 22; // above the highest chat
            const lx = core.cx - Math.sqrt(Math.max(0, arc.radius * arc.radius - (core.cy - labelY) ** 2));
            return (
              <g key={arc.id}>
                <circle cx={core.cx} cy={core.cy} r={arc.radius} className={`orbit-arc${arc.kind === 'active' ? ' is-core' : ''}`} />
                {arc.named && lx > room.left + 32 && lx < core.edgeX - 32 && (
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
          {core.statsLines.map((line, i) => (
            <text key={line} x={textX} y={titleY + core.titleLines.length * titleLineH + 10 + i * 16} className="orbit-sun-about">
              {line}
            </text>
          ))}
          {onOpenFiles && (
            <text x={textX} y={titleY + core.titleLines.length * titleLineH + 18 + core.statsLines.length * 16} className="orbit-sun-meta">
              Open Files map →
            </text>
          )}
        </g>

        {/* Every planet IS a chat — rendered with editorial Saturn-wrap segmented progress rings */}
        {layout.planets.map((p: ChatPlanet) => {
          const isPicked = pickedChatId === p.node.id;
          const isHovered = hoveredId === p.node.id;
          const isDim = hoveredId !== null && !connected.has(p.node.id);
          const isLive = p.tone === 'live';
          const isAttn = p.tone === 'attn';
          const ringGeo = buildPlanetWrapRing(p.r, p.loop, {
            round: p.round,
            needsYou: isAttn,
            tiltDeg: p.ring === 'moon' ? -15 : -19,
          });
          const lbl = labelCoords(p);
          const lineStep = p.ring === 'moon' ? 14 : 15;
          // Anchor fileCount mini-hex neatly outside the wrapped ring rim (never obscuring the glowing sphere)
          const badgeX = ringGeo.rx * 0.92;
          const badgeY = -Math.max(p.r * 0.98, ringGeo.outerExtentY * 0.96);

          return (
            <g
              key={p.node.id}
              transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
              className={`orbit-body${isDim ? ' is-dim' : ''}${liesBack(p.pastKey, p.node.status) ? ' is-archived' : ''}${isHovered || isPicked ? ' is-lit' : ''}${p.labelTucked ? ' is-tucked' : ''}`}
              role="button"
              tabIndex={0}
              data-testid={`chat-planet-${p.node.id}`}
              data-label-placement={p.labelPlacement}
              aria-label={`Open chat ${p.title} (${p.statusText})`}
              onMouseEnter={() => enterPlanet(p.node.id)}
              onMouseLeave={() => leavePlanet(p.node.id)}
              onFocus={() => enterPlanet(p.node.id)}
              onClick={() => onOpenChat(p.node.id, p.pastKey)}
              onContextMenu={(e) => onMenu(e, p.node, p.pastKey)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenChat(p.node.id, p.pastKey);
                }
              }}
            >
              {/* Atmospheric glow */}
              <circle
                r={p.r * (isHovered || isPicked ? 2.55 : 2.15)}
                fill={liesBack(p.pastKey, p.node.status) && !isHovered && !isPicked ? 'none' : TONE_HALO[p.tone]}
                className={isLive ? 'orbit-pulse' : undefined}
              />

              {/* LAYER 1 (BEHIND SPHERE): Back hemisphere of illustrated Saturn-wrap ring */}
              <g aria-hidden="true" className="orbit-wrap-back">
                {ringGeo.outerHalo && (
                  <path
                    d={ringGeo.outerHalo.backPath}
                    className="orbit-wrap-multi-halo"
                    opacity={0.42}
                  />
                )}
                <path d={ringGeo.backTrackPath} className="orbit-wrap-track is-back" />
                {ringGeo.segments.map(
                  (seg) =>
                    seg.backPath && (
                      <path
                        key={`b-${seg.index}`}
                        d={seg.backPath}
                        fill="none"
                        stroke={RING_STEP_STROKE[seg.state]}
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeOpacity={0.62}
                        className={seg.state === 'attn' ? 'orbit-ring-attn-pulse' : undefined}
                      />
                    )
                )}
                {ringGeo.segments.map(
                  (seg) =>
                    seg.leadingDot &&
                    !seg.leadingDot.inFront && (
                      <circle
                        key={`bd-${seg.index}`}
                        cx={seg.leadingDot.x.toFixed(1)}
                        cy={seg.leadingDot.y.toFixed(1)}
                        r={3.2}
                        fill="var(--ink)"
                        opacity={0.78}
                        className="orbit-leading-dot"
                      />
                    )
                )}
              </g>

              {/* LAYER 2 (MIDDLE): Shaded 3D chat planet sphere — occludes back ring cleanly */}
              <circle r={p.r} fill={TONE_FILL[p.tone]} />

              {/* Subtle focus/selection silhouette around the sphere when picked or hovered */}
              {(isPicked || isHovered) && (
                <ellipse
                  rx={(ringGeo.outerHalo ? ringGeo.outerHalo.rx : ringGeo.rx) + 4}
                  ry={(ringGeo.outerHalo ? ringGeo.outerHalo.ry : ringGeo.ry) + 3}
                  transform={`rotate(${ringGeo.tiltDeg})`}
                  className="orbit-ring-select"
                />
              )}

              {/* LAYER 3 (IN FRONT OF SPHERE): Front hemisphere of illustrated Saturn-wrap ring */}
              <g aria-hidden="true" className="orbit-wrap-front">
                {ringGeo.outerHalo && (
                  <path
                    d={ringGeo.outerHalo.frontPath}
                    className="orbit-wrap-multi-halo"
                    opacity={0.68}
                  />
                )}
                <path d={ringGeo.frontTrackPath} className="orbit-wrap-track" />
                {ringGeo.segments.map(
                  (seg) =>
                    seg.frontPath && (
                      <path
                        key={`f-${seg.index}`}
                        d={seg.frontPath}
                        fill="none"
                        stroke={RING_STEP_STROKE[seg.state]}
                        strokeWidth={2.2}
                        strokeLinecap="round"
                        className={seg.state === 'attn' ? 'orbit-ring-attn-pulse' : undefined}
                      />
                    )
                )}
                {ringGeo.segments.map(
                  (seg) =>
                    seg.leadingDot &&
                    seg.leadingDot.inFront && (
                      <g key={`fd-${seg.index}`}>
                        <circle
                          cx={seg.leadingDot.x.toFixed(1)}
                          cy={seg.leadingDot.y.toFixed(1)}
                          r={6.2}
                          fill="var(--ink)"
                          fillOpacity={0.22}
                        />
                        <circle
                          cx={seg.leadingDot.x.toFixed(1)}
                          cy={seg.leadingDot.y.toFixed(1)}
                          r={3.2}
                          fill="var(--ink)"
                          className="orbit-leading-dot"
                        />
                      </g>
                    )
                )}
              </g>

              {/* Multi-round whisper badge (`r2` / `r3`) tucked on the outer halo rim */}
              {ringGeo.outerHalo && p.round > 1 && (
                <g
                  transform={`translate(${ringGeo.outerHalo.badgeX.toFixed(1)} ${ringGeo.outerHalo.badgeY.toFixed(1)})`}
                  aria-hidden="true"
                >
                  <rect x={-10} y={-6.5} width={20} height={13} rx={6.5} className="orbit-round-pill" />
                  <text y={3.2} className="orbit-round-pill-text">
                    {`r${p.round}`}
                  </text>
                </g>
              )}

              {/* File count mini-hex badge anchored cleanly OUTSIDE the wrap ring */}
              {p.fileCount > 0 && (
                <g
                  transform={`translate(${badgeX.toFixed(1)} ${badgeY.toFixed(1)})`}
                  aria-hidden="true"
                >
                  <path d={miniHexPath(0, 0, 9.2)} className="orbit-file-hex-badge" />
                  <text y={3.2} className="orbit-chat-badge-text">
                    {p.fileCount > 9 ? '9+' : p.fileCount}
                  </text>
                </g>
              )}

              {/* Shared-file conflict micro-beacon tucked onto planet upper-left rim */}
              {p.conflictFiles.length > 0 && (
                <g
                  transform={`translate(${(-p.r * 0.84).toFixed(1)} ${(-p.r * 0.84).toFixed(1)})`}
                  aria-hidden="true"
                >
                  <circle r={5.2} fill="var(--warning)" stroke="var(--bg)" strokeWidth={1.4} />
                  <text y={2.8} textAnchor="middle" fill="#181715" fontSize="7.5" fontWeight="800" fontFamily="var(--font-mono)">
                    !
                  </text>
                </g>
              )}

              {/* Radially outward title + status + age */}
              {p.labelLines.map((line, i) => (
                <text
                  key={i}
                  x={lbl.x}
                  y={lbl.startY + i * lineStep}
                  style={{ textAnchor: lbl.anchor }}
                  className={p.ring === 'moon' ? 'orbit-label-moon' : 'orbit-label-main'}
                >
                  {line}
                </text>
              ))}
              <text
                x={lbl.x}
                y={lbl.startY + p.labelLines.length * lineStep + 1}
                className="orbit-label-about"
                style={{
                  textAnchor: lbl.anchor,
                  ...(p.tone === 'attn'
                    ? { fill: 'var(--accent)' }
                    : p.tone === 'done'
                      ? { fill: 'var(--ok)' }
                      : p.tone === 'bad'
                        ? { fill: 'var(--danger)' }
                        : {}),
                }}
              >
                {p.statusText}
              </text>
              <text
                x={lbl.x}
                y={lbl.startY + p.labelLines.length * lineStep + 14}
                style={{ textAnchor: lbl.anchor }}
                className="orbit-label-age"
              >
                {formatShortAge(p.node.updatedMinutesAgo)}
              </text>
            </g>
          );
        })}

        {/* Clickable mini-hex file moons fanned around the hovered/selected chat planet (HexMap heat palette) */}
        {activePlanet && activeFileMoons.length > 0 && (() => {
          const fanR = Math.max(68, activePlanet.ringExtentX + 36);
          // Fan file moons strictly AWAY from the planet's own label so mini-hexes never cover the title!
          const lp = activePlanet.labelPlacement;
          const nearTop = activePlanet.y < room.top + 130;
          const centerAngle =
            lp === 'left'
              ? nearTop
                ? Math.PI * 0.22
                : -Math.PI * 0.24
              : lp === 'right'
                ? nearTop
                  ? Math.PI * 0.78
                  : -Math.PI * 0.76
                : lp === 'top'
                  ? Math.PI * 0.5
                  : nearTop
                    ? -Math.PI * 0.14
                    : -Math.PI * 0.5;
          const stepA = activeFileMoons.length <= 2 ? 0.58 : Math.min(0.5, 1.85 / Math.max(1, activeFileMoons.length - 1));
          const startA = centerAngle - ((activeFileMoons.length - 1) * stepA) / 2;

          return (
            <g
              data-testid="chat-file-hex-moons"
              transform={`translate(${activePlanet.x.toFixed(1)} ${activePlanet.y.toFixed(1)})`}
              onMouseEnter={() => enterPlanet(activePlanet.node.id)}
              onMouseLeave={() => leavePlanet(activePlanet.node.id)}
            >
              {activeFileMoons.map((moon, idx) => {
                const a = startA + idx * stepA;
                const mx = fanR * Math.cos(a);
                const my = fanR * Math.sin(a);
                const heatPct = Math.round(32 + moon.warmth * 68);
                const hexFill = `color-mix(in srgb, var(--accent) ${heatPct}%, var(--bg-subtle))`;
                const onRight = Math.cos(a) >= 0;
                const labelX = onRight ? 13 : -13;
                // The card of the chat one points at lists its files; elsewhere a name needs free room
                const at = { x: activePlanet.x + mx + labelX, y: activePlanet.y + my };
                const nameW = Math.min(14, moon.label.length) * 5.6;
                const nameRect = { left: onRight ? at.x : at.x - nameW, right: onRight ? at.x + nameW : at.x, top: at.y - 6, bottom: at.y + 6 };
                const named =
                  !hovered &&
                  !layout.planets.some(
                    (p) => p !== activePlanet && (rectsOverlap(nameRect, planetBodyRect(p), 2) || (!p.labelTucked && rectsOverlap(nameRect, planetLabelRect(p), 2)))
                  );
                const jumpToFile = () => {
                  if (moon.filePath && onOpenFile) onOpenFile(moon.filePath, moon.partId);
                  else if (moon.partId && onOpenTerritory) onOpenTerritory(moon.partId);
                  else onOpenFiles?.();
                };

                return (
                  <g
                    key={moon.id}
                    className="orbit-file-moon"
                    data-testid={`chat-file-moon-${moon.filePath ?? moon.partId ?? idx}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`Inspect ${moon.filePath ?? moon.label} in Files map`}
                    onClick={(e) => {
                      e.stopPropagation();
                      jumpToFile();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        jumpToFile();
                      }
                    }}
                  >
                    <line
                      x1={(activePlanet.ringExtentY + 4) * Math.cos(a)}
                      y1={(activePlanet.ringExtentY + 4) * Math.sin(a)}
                      x2={(fanR - 10) * Math.cos(a)}
                      y2={(fanR - 10) * Math.sin(a)}
                      stroke="var(--accent)"
                      strokeOpacity={0.48}
                      strokeWidth={1}
                      strokeDasharray="2 3"
                    />
                    <g transform={`translate(${mx.toFixed(1)} ${my.toFixed(1)})`}>
                      <circle r={13} fill="transparent" />
                      <path
                        d={miniHexPath(0, 0, 9.2)}
                        fill={hexFill}
                        stroke="var(--accent)"
                        strokeOpacity={0.85}
                        strokeWidth={1}
                        className="orbit-file-moon-hex"
                      />
                      <text
                        x={labelX}
                        y={3.5}
                        textAnchor={onRight ? 'start' : 'end'}
                        className={`orbit-file-moon-label${named ? '' : ' is-tucked'}`}
                      >
                        {truncateLabel(moon.label, 14)}
                      </text>
                      <title>{`${moon.filePath ?? moon.label}${moon.partId ? ` (${moon.partId})` : ''} · Open in Files`}</title>
                    </g>
                  </g>
                );
              })}
            </g>
          );
        })()}
      </svg>

      {/* Shared-File Conflict Radar Banner (only when 2+ active chats edit the same file) */}
      {!dimmed && layout.conflicts.length > 0 && (
        <div
          style={{ left: room.left, top: room.top + 8 }}
          data-testid="orbit-conflict-radar"
          className="absolute z-20 flex flex-wrap items-center gap-2"
        >
          {layout.conflicts.slice(0, 2).map((c) => (
            <button
              key={c.filePath}
              type="button"
              data-testid={`orbit-conflict-chip-${c.filePath}`}
              onClick={(e) => {
                e.stopPropagation();
                onResolveConflict?.(c.filePath);
              }}
              className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--warning)]/45 bg-[var(--bg)]/88 px-2.5 py-1 text-[11px] font-medium text-[var(--warning)] shadow-md backdrop-blur-md transition-colors hover:border-[var(--warning)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="font-mono tabular-nums">
                {c.chatIds.length} chats editing {c.filePath}
              </span>
              <span className="text-[10px] opacity-80">· Compare</span>
            </button>
          ))}
        </div>
      )}

      {/* Compact Live Corner Mini-Map (~188x114px, bottom-left) mirroring HexMap's real territories with hover/active labels */}
      {showMiniMap && (
        <div
          data-testid="chat-orbit-minimap"
          style={{ left: room.left, bottom: room.bottom + 14, width: MINI_MAP_W, height: MINI_MAP_H }}
          className="absolute z-20 flex flex-col overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--bg)]/88 shadow-xl backdrop-blur-md"
        >
          <div className="flex h-[26px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border)]/70 px-2.5">
            <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">Files</span>
            <span
              className={`truncate font-mono text-[10px] tabular-nums ${
                hoveredMiniTerritory || activeTerritoryNames.length > 0 ? 'text-[var(--accent)]' : 'text-[var(--muted)]'
              }`}
            >
              {hoveredMiniTerritory
                ? `${hoveredMiniTerritory.label} · ${hoveredMiniTerritory.fileCount}`
                : activeTerritoryNames.length > 0
                  ? activeTerritoryNames.slice(0, 2).join(', ')
                  : `${miniMap.territories.length} areas`}
            </span>
          </div>
          <svg
            width={188}
            height={86}
            viewBox={`0 0 ${miniMap.width} ${miniMap.height}`}
            className="block h-[86px] w-[188px]"
            role="group"
            aria-label={`Files mini-map for ${project}`}
          >
            {miniMap.territories.map((t) => {
              const isHit = activeTerritoryIds.has(t.partId);
              const isHover = hoveredMiniPartId === t.partId;
              const showLabel = isHit || isHover || miniMap.territories.length <= 5;
              return (
                <g
                  key={t.partId}
                  role="button"
                  tabIndex={0}
                  data-testid={`orbit-minimap-part-${t.partId}`}
                  data-highlighted={isHit ? 'true' : 'false'}
                  aria-label={`Jump to ${t.label} (${t.fileCount} files) in Files map`}
                  onMouseEnter={() => setHoveredMiniPartId(t.partId)}
                  onMouseLeave={() => setHoveredMiniPartId((cur) => (cur === t.partId ? null : cur))}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onOpenTerritory) onOpenTerritory(t.partId);
                    else onOpenFiles?.();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (onOpenTerritory) onOpenTerritory(t.partId);
                      else onOpenFiles?.();
                    }
                  }}
                >
                  <path
                    d={t.polygonPath}
                    className={`orbit-minimap-poly${isHover ? ' is-hover' : isHit ? ' is-hit' : ''}`}
                  />
                  <circle
                    cx={t.cx}
                    cy={t.cy - (showLabel ? 4 : 0)}
                    r={t.dotR}
                    fill={isHit || isHover ? 'var(--accent)' : 'var(--ink-secondary)'}
                    fillOpacity={isHit || isHover ? 0.95 : 0.34 + t.warmth * 0.42}
                    pointerEvents="none"
                  />
                  {showLabel && (
                    <text
                      x={t.cx}
                      y={t.cy + t.dotR + 7}
                      className={`orbit-minimap-label${isHit || isHover ? ' is-lit' : ''}`}
                    >
                      {truncateLabel(t.label, 8)}
                    </text>
                  )}
                  <title>{`${t.label} (${t.fileCount} files) · Click to open in Files`}</title>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {/* Calm bottom-right filter controls */}
      {!dimmed && totalCounts.total > 0 && (
        <div
          style={{ right: room.right, bottom: room.bottom + 14 }}
          className="absolute z-20 flex items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--bg)]/82 p-0.5 text-[11px] backdrop-blur-md"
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

      {/* Calm empty state */}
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

      {/* Interactive Harness Popover (pointer-events-auto with 180ms grace delay!) */}
      {!dimmed && !menuOpen && hovered && (() => {
        const parentPlanet = hovered.parentChatId
          ? layout.planets.find((p) => p.node.id === hovered.parentChatId) ?? null
          : null;
        const placeLeft = hovered.x > layout.width - 390;
        const cardW = 292;
        const cardLeft = placeLeft
          ? Math.max(room.left + 12, hovered.x - hovered.ringExtentX - cardW - 18)
          : Math.min(layout.width - cardW - room.right - 12, Math.max(room.left + 12, hovered.x + hovered.ringExtentX + 18));
        const cardTop = Math.min(
          layout.height - 290 - room.bottom,
          Math.max(room.top + 12, hovered.y - 68)
        );
        const maxChurn = Math.max(
          1,
          ...(hovered.node.files ?? []).map((f) => (f.added ?? 0) + (f.removed ?? 0))
        );
        const isRunning = hovered.node.status === 'running' || hovered.node.status === 'queued';

        return (
          <div
            data-testid="orbit-interactive-popover"
            onMouseEnter={() => enterPlanet(hovered.node.id)}
            onMouseLeave={() => leavePlanet(hovered.node.id)}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => onMenu(e, hovered.node, hovered.pastKey)}
            style={{ left: cardLeft, top: cardTop, width: cardW }}
            className="orbit-hover-card pointer-events-auto absolute z-30 rounded-[12px] border border-[var(--border)] bg-[var(--bg)]/96 p-3 shadow-2xl backdrop-blur-md"
          >
            {/* Header: Title + age */}
            <div className="flex items-start justify-between gap-2">
              <span className="text-[12.5px] font-semibold leading-snug text-[var(--ink)]">{hovered.title}</span>
              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                {formatShortAge(hovered.node.updatedMinutesAgo)}
              </span>
            </div>

            {/* Clean unboxed metadata strip: status · round · agent · tokens · est cost */}
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
              <span
                className="font-medium"
                style={
                  hovered.tone === 'attn'
                    ? { color: 'var(--accent)' }
                    : hovered.tone === 'done'
                      ? { color: 'var(--ok)' }
                      : hovered.tone === 'bad'
                        ? { color: 'var(--danger)' }
                        : { color: 'var(--ink)' }
                }
              >
                {hovered.statusText}
              </span>
              <span aria-hidden="true">·</span>
              <span>{agentName(hovered.node.agent)}</span>
              {hovered.totalTokens > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{(hovered.totalTokens / 1000).toFixed(1)}k tok</span>
                </>
              )}
            </div>

            {parentPlanet && (
              <p className="mt-1 truncate font-mono text-[10px] text-[var(--muted)]">
                ↳ from {truncateLabel(parentPlanet.title, 34)}
              </p>
            )}

            {hovered.conflictFiles.length > 0 && (
              <button
                type="button"
                onClick={() => onResolveConflict?.(hovered.conflictFiles[0])}
                className="mt-1.5 flex w-full items-center gap-1.5 rounded-[6px] border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-2 py-1 text-left font-mono text-[10px] text-[var(--warning)] hover:bg-[var(--warning)]/16 cursor-pointer"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span className="truncate">Shared conflict: {hovered.conflictFiles.join(', ')}</span>
              </button>
            )}

            {hovered.node.summary && (
              <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                {hovered.node.summary}
              </p>
            )}

            {/* Touched files list with proportional +add/-del micro-bars — click opens Artifact Viewer */}
            {hovered.node.files.length > 0 && (
              <div className="mt-2 space-y-1 border-t border-[var(--border)] pt-2">
                {hovered.node.files.slice(0, 4).map((f) => {
                  const base = f.path.slice(f.path.lastIndexOf('/') + 1);
                  const added = f.added ?? 0;
                  const removed = f.removed ?? 0;
                  const total = added + removed;
                  const addPct = total > 0 ? Math.max(8, Math.round((added / maxChurn) * 100)) : 0;
                  const delPct = total > 0 ? Math.max(8, Math.round((removed / maxChurn) * 100)) : 0;
                  return (
                    <button
                      key={f.path}
                      type="button"
                      data-testid={`popover-file-${f.path}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (onPreviewFile) onPreviewFile(f.path, hovered.node);
                        else onOpenFile?.(f.path);
                      }}
                      className="group flex w-full items-center gap-2 rounded-[6px] px-1.5 py-1 text-left transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      <FileCode2 className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                      <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-[var(--ink)] group-hover:text-[var(--accent)]">
                        {base}
                      </span>
                      {total > 0 && (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[9.5px] tabular-nums">
                            {added > 0 && <span className="text-[var(--ok)]">+{added}</span>}
                            {added > 0 && removed > 0 && ' '}
                            {removed > 0 && <span className="text-[var(--danger)]">-{removed}</span>}
                          </span>
                          <div className="flex h-1.5 w-10 overflow-hidden rounded-full bg-[var(--bg-hover)]" aria-hidden="true">
                            {added > 0 && (
                              <div className="h-full bg-[var(--ok)]" style={{ width: `${Math.min(100, addPct)}%` }} />
                            )}
                            {removed > 0 && (
                              <div className="h-full bg-[var(--danger)]" style={{ width: `${Math.min(100, delPct)}%` }} />
                            )}
                          </div>
                        </div>
                      )}
                    </button>
                  );
                })}
                {hovered.node.files.length > 4 && (
                  <div className="px-1.5 font-mono text-[10px] text-[var(--muted)]">
                    +{hovered.node.files.length - 4} more files
                  </div>
                )}
              </div>
            )}

            {/* One-click interactive harness action bar */}
            <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t border-[var(--border)] pt-2">
              <button
                type="button"
                data-testid="popover-action-open"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenChat(hovered.node.id, hovered.pastKey);
                }}
                className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--btn-primary)] px-2 py-1 text-[10.5px] font-medium text-[var(--btn-primary-ink)] transition-opacity hover:opacity-90 cursor-pointer"
              >
                <MessageSquare className="h-3 w-3" />
                <span>Open chat</span>
              </button>
              <button
                type="button"
                data-testid="popover-action-split"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenChat(hovered.node.id, hovered.pastKey);
                }}
                className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
              >
                <Columns2 className="h-3 w-3" />
                <span>Split</span>
              </button>
              {onOpenFiles && (
                <button
                  type="button"
                  data-testid="popover-action-files"
                  onClick={(e) => {
                    e.stopPropagation();
                    const firstPart = resolveChatTerritoryIds(hovered.node, graph)[0];
                    if (firstPart && onOpenTerritory) onOpenTerritory(firstPart);
                    else onOpenFiles();
                  }}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <FolderGit2 className="h-3 w-3" />
                  <span>Files</span>
                </button>
              )}
              {onForkChat && !hovered.pastKey && (
                <button
                  type="button"
                  data-testid="popover-action-fork"
                  onClick={(e) => {
                    e.stopPropagation();
                    onForkChat(hovered.node);
                  }}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <GitBranch className="h-3 w-3" />
                  <span>Fork</span>
                </button>
              )}
              {isRunning && onStopChat && !hovered.node.source && (
                <button
                  type="button"
                  data-testid="popover-action-stop"
                  onClick={(e) => {
                    e.stopPropagation();
                    onStopChat(hovered.node);
                  }}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--danger)]/45 bg-[var(--danger)]/10 px-2 py-1 text-[10.5px] text-[var(--danger)] transition-colors hover:bg-[var(--danger)]/20 cursor-pointer"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>Stop</span>
                </button>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
