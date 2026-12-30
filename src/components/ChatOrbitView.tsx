import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Columns2,
  FileCode2,
  FolderGit2,
  GitBranch,
  MessageSquare,
  MessageSquarePlus,
  Square,
  X,
} from 'lucide-react';
import { isCriticalMemoryHealth, resolveChatHealth } from '../engine/chatHealth';
import {
  computeChatOrbitLayout,
  type ChatOrbRing,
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
import { litCells, memoryTone, onTrackTone } from '../engine/usage';
import { useProjectRepoGraph } from '../engine/useProjectRepoGraph';
import { formatShortAge, liesBack, type WorkNode } from '../engine/workGraph';
import { CellBar } from './CellBar';
import { CosmicDefs, CosmicStarfield, miniHexPath, truncateLabel } from './CosmicDefs';

export interface ChatOrbitViewProps {
  project: string;
  version?: unknown;
  chats: readonly ChatOrbitInput[];
  pickedChatId: string | null;
  liveAvailable?: boolean;
  room: { left: number; top: number; right: number; bottom: number };
  onOpenChat: (chatId: string, pastKey?: string) => void;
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
  /** Opens the Project Overview Field Note drawer when clicking the Core Sun. */
  onOpenProjectOverview?: () => void;
  /** Opens a Chat Field Note inside the wiki reader drawer. */
  onReadChat?: (node: WorkNode) => void;
  /** Starts a fresh handoff chat directly from a planet popover. */
  onFreshChat?: (node: WorkNode) => void;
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

const RING_LABEL: Record<ChatOrbRing, string> = {
  now: 'NOW',
  today: 'TODAY',
  recent: 'RECENT',
  dormant: 'DORMANT',
};

const TONE_PALETTE: Record<ChatOrbTone, { hi: string; mid: string; lo: string }> = {
  live: { hi: '#FFFFFF', mid: '#DDDCD4', lo: '#4F4E47' },
  attn: { hi: '#FAD0BE', mid: '#D97757', lo: '#5B2617' },
  bad: { hi: '#FFC4BF', mid: '#E06C65', lo: '#541E1B' },
  done: { hi: '#C3EAD5', mid: '#5E9F80', lo: '#1C3629' },
  calm: { hi: '#A8A8A0', mid: '#5C5B54', lo: '#22221E' },
};

const planetGradId = (id: string) => `orb-lit-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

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
  onOpenFiles,
  onOpenTerritory,
  onOpenFile,
  onPreviewFile,
  onForkChat,
  onStopChat,
  onResolveConflict,
  onOpenProjectOverview,
  onReadChat,
  onFreshChat,
  dimmed = false,
}: ChatOrbitViewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const [size, setSize] = useState({ width: 1200, height: 740 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedPlanetId, setFocusedPlanetId] = useState<string | null>(null);
  const [hoveredMiniPartId, setHoveredMiniPartId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ChatFilter>('all');

  useEffect(() => {
    setFocusedPlanetId(null);
    setHoveredId(null);
  }, [project]);

  useEffect(() => {
    if (!focusedPlanetId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setFocusedPlanetId(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [focusedPlanetId]);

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

  const layout = useMemo(
    () => computeChatOrbitLayout(project, filteredChats, size.width, size.height, room),
    [filteredChats, project, room, size.height, size.width]
  );

  const miniMap = useMemo(() => buildCornerMiniMapLayout(graph, 188, 86), [graph]);

  const { core } = layout;
  const textX = layout.width - room.right - 26;
  const titleLineH = 29;
  const titleY = core.cy - (core.titleLines.length * titleLineH) / 2 - 14;

  const guideRadii = useMemo(() => {
    if (layout.arcs.length >= 2) return [];
    const span = Math.max(220, core.edgeX - (room.left + 120));
    return [
      { id: 'guide-1', radius: core.r + span * 0.18, label: 'NOW' },
      { id: 'guide-2', radius: core.r + span * 0.44, label: 'TODAY' },
      { id: 'guide-3', radius: core.r + span * 0.70, label: 'RECENT' },
      { id: 'guide-4', radius: core.r + span * 0.94, label: 'DORMANT' },
    ];
  }, [core.edgeX, core.r, layout.arcs.length, room.left]);

  const focusedPlanet = focusedPlanetId
    ? layout.planets.find((p) => p.node.id === focusedPlanetId) ?? null
    : null;
  const hovered = hoveredId ? layout.planets.find((p) => p.node.id === hoveredId) ?? null : null;
  const pickedPlanet = pickedChatId ? layout.planets.find((p) => p.node.id === pickedChatId) ?? null : null;
  const inspectorPlanet = focusedPlanet ?? hovered;
  const activePlanet = focusedPlanet ?? hovered ?? pickedPlanet;
  const spotlightId = focusedPlanet?.node.id ?? hoveredId;

  const focusedChildMoons = useMemo(() => {
    if (!inspectorPlanet) return [] as ChatPlanet[];
    return layout.planets.filter((p) => p.parentChatId === inspectorPlanet.node.id);
  }, [inspectorPlanet, layout.planets]);

  const activeTerritoryIds = useMemo(() => {
    if (!activePlanet) return new Set<string>();
    return new Set(resolveChatTerritoryIds(activePlanet.node, graph));
  }, [activePlanet, graph]);

  const activeFileMoons = useMemo(() => {
    if (!inspectorPlanet || dimmed) return [];
    return buildChatFileMoons(inspectorPlanet.node, graph, 6);
  }, [inspectorPlanet, dimmed, graph]);

  const connected = useMemo(() => {
    const s = new Set<string>();
    if (!spotlightId) return s;
    s.add(spotlightId);
    for (const l of layout.links) {
      if (l.fromId === spotlightId) s.add(l.toId);
      if (l.toId === spotlightId) s.add(l.fromId);
    }
    // Include descendant moons when focusing a parent planet
    let added = true;
    while (added) {
      added = false;
      for (const p of layout.planets) {
        if (p.parentChatId && s.has(p.parentChatId) && !s.has(p.node.id)) {
          s.add(p.node.id);
          added = true;
        }
      }
    }
    return s;
  }, [spotlightId, layout.links, layout.planets]);

  const hoveredMiniTerritory = hoveredMiniPartId
    ? miniMap.territories.find((t) => t.partId === hoveredMiniPartId) ?? null
    : null;

  const activeTerritoryNames = useMemo(() => {
    if (activeTerritoryIds.size === 0) return [];
    return miniMap.territories.filter((t) => activeTerritoryIds.has(t.partId)).map((t) => t.label);
  }, [activeTerritoryIds, miniMap.territories]);

  return (
    <div ref={boxRef} className="cosmic-canvas absolute inset-0 z-10 overflow-clip select-none" data-testid="chat-orbit-view">
      <svg
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="orbit-enter absolute inset-0 h-full w-full"
        role="img"
        aria-label={`Chats in ${project}`}
        onClick={() => {
          if (focusedPlanetId) setFocusedPlanetId(null);
        }}
      >
        <CosmicDefs />
        {/* Per-planet directional radial lighting facing the right-side Core Sun */}
        <defs>
          {layout.planets.map((p) => {
            const pal = TONE_PALETTE[p.tone];
            const fx = Math.max(18, Math.min(84, 50 + p.sunDirX * 30)).toFixed(1);
            const fy = Math.max(18, Math.min(82, 46 + p.sunDirY * 26)).toFixed(1);
            return (
              <radialGradient
                key={p.node.id}
                id={planetGradId(p.node.id)}
                cx={`${fx}%`}
                cy={`${fy}%`}
                r="82%"
                fx={`${fx}%`}
                fy={`${fy}%`}
              >
                <stop offset="0%" stopColor={pal.hi} />
                <stop offset="46%" stopColor={pal.mid} />
                <stop offset="100%" stopColor={pal.lo} />
              </radialGradient>
            );
          })}
        </defs>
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
            const hasConflicts = !dimmed && layout.conflicts.length > 0;
            const labelY = Math.max(room.top + (hasConflicts ? 84 : 58), hasConflicts ? 104 : 72);
            const lx = core.cx - Math.sqrt(Math.max(0, arc.radius * arc.radius - (core.cy - labelY) ** 2));
            return (
              <g key={arc.id}>
                <circle
                  cx={core.cx}
                  cy={core.cy}
                  r={arc.radius}
                  strokeOpacity={arc.empty ? 0.34 : undefined}
                  className={`orbit-arc${arc.kind === 'now' ? ' is-core' : arc.empty ? ' is-guide' : ''}`}
                />
                {lx > room.left + 26 && lx < core.edgeX - 24 && (
                  <text x={lx} y={labelY - 8} opacity={arc.empty ? 0.45 : 0.9} className="orbit-arc-label">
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

        {/* Right giant Core semicircle — Project identity + live chat summary (click opens Project Overview) */}
        <g
          className={onOpenProjectOverview || onOpenFiles ? 'cursor-pointer' : undefined}
          role={onOpenProjectOverview || onOpenFiles ? 'button' : undefined}
          tabIndex={onOpenProjectOverview || onOpenFiles ? 0 : undefined}
          data-testid="chat-orbit-core"
          aria-label={onOpenProjectOverview ? `Open ${project} Project Overview` : `Open ${project} Files map`}
          onClick={onOpenProjectOverview ?? onOpenFiles}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              (onOpenProjectOverview ?? onOpenFiles)?.();
            }
          }}
        >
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
          {(onOpenProjectOverview || onOpenFiles) && (
            <text x={textX} y={titleY + core.titleLines.length * titleLineH + 34} className="orbit-sun-meta">
              {onOpenProjectOverview ? 'Project overview →' : 'Open Files map →'}
            </text>
          )}
        </g>

        {/* Subtle satellite sub-orbit ring around the focused/hovered planet when child moons exist */}
        {spotlightId && (() => {
          const parent = layout.planets.find((p) => p.node.id === spotlightId);
          if (!parent) return null;
          const moons = layout.planets.filter((p) => p.parentChatId === parent.node.id);
          if (moons.length === 0) return null;
          const subR = Math.max(...moons.map((m) => Math.hypot(m.x - parent.x, m.y - parent.y)));
          return (
            <circle
              cx={parent.x.toFixed(1)}
              cy={parent.y.toFixed(1)}
              r={subR.toFixed(1)}
              fill="none"
              stroke="var(--accent)"
              strokeOpacity={0.36}
              strokeWidth={1}
              strokeDasharray="4 4"
              data-testid="planet-subchat-orbit-ring"
              aria-hidden="true"
            />
          );
        })()}

        {/* Every planet IS a chat — single-click reveals sub-chats & moons, double-click opens chat */}
        {layout.planets.map((p: ChatPlanet) => {
          const isPicked = pickedChatId === p.node.id;
          const isFocused = focusedPlanetId === p.node.id;
          const isHovered = hoveredId === p.node.id;
          const isDim = spotlightId !== null && !connected.has(p.node.id);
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

          const showSecondaryBadges = isHovered || isPicked || isFocused;
          const planetHealth = resolveChatHealth(p.node);
          const criticalMem = isCriticalMemoryHealth(planetHealth);

          return (
            <g
              key={p.node.id}
              transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
              style={isDim ? undefined : { opacity: showSecondaryBadges ? 1 : p.depthOpacity }}
              className={`orbit-body${isDim ? ' is-dim' : ''}${liesBack(p.pastKey, p.node.status) ? ' is-archived' : ''}${isHovered || isPicked || isFocused ? ' is-lit' : ''}`}
              role="button"
              tabIndex={0}
              data-testid={`chat-planet-${p.node.id}`}
              data-orbit-ring={p.ring}
              data-focused={isFocused ? 'true' : 'false'}
              data-label-placement={p.labelPlacement}
              aria-label={`Inspect ${p.title} (${p.statusText}) — double-click to open chat`}
              onMouseEnter={() => enterPlanet(p.node.id)}
              onMouseLeave={() => leavePlanet(p.node.id)}
              onFocus={() => enterPlanet(p.node.id)}
              onClick={(e) => {
                e.stopPropagation();
                setFocusedPlanetId((cur) => (cur === p.node.id ? null : p.node.id));
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setFocusedPlanetId(null);
                onOpenChat(p.node.id, p.pastKey);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (isFocused) {
                    setFocusedPlanetId(null);
                    onOpenChat(p.node.id, p.pastKey);
                  } else {
                    setFocusedPlanetId(p.node.id);
                  }
                } else if (e.key === ' ') {
                  e.preventDefault();
                  setFocusedPlanetId((cur) => (cur === p.node.id ? null : p.node.id));
                }
              }}
            >
              {/* Atmospheric glow */}
              <circle
                r={p.r * (isHovered || isPicked || isFocused ? 2.55 : 2.15)}
                fill={liesBack(p.pastKey, p.node.status) && !isHovered && !isPicked && !isFocused ? 'none' : TONE_HALO[p.tone]}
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

              {/* LAYER 2 (MIDDLE): Shaded 3D chat planet sphere lit toward the Core Sun */}
              <circle r={p.r} fill={`url(#${planetGradId(p.node.id)})`} data-sun-lit="true" />

              {/* Subtle focus/selection silhouette around the sphere when picked, hovered, or focused */}
              {(isPicked || isHovered || isFocused) && (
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

              {/* Multi-round whisper badge (`r2` / `r3`) — hidden at rest for calm sky, shown on hover/focus */}
              {showSecondaryBadges && ringGeo.outerHalo && p.round > 1 && (
                <g
                  transform={`translate(${ringGeo.outerHalo.badgeX.toFixed(1)} ${ringGeo.outerHalo.badgeY.toFixed(1)})`}
                  data-testid={`planet-round-badge-${p.node.id}`}
                  aria-hidden="true"
                >
                  <rect x={-10} y={-6.5} width={20} height={13} rx={6.5} className="orbit-round-pill" />
                  <text y={3.2} className="orbit-round-pill-text">
                    {`r${p.round}`}
                  </text>
                </g>
              )}

              {/* File count mini-hex badge — hidden at rest for calm sky, shown on hover/focus */}
              {showSecondaryBadges && p.fileCount > 0 && (
                <g
                  transform={`translate(${badgeX.toFixed(1)} ${badgeY.toFixed(1)})`}
                  data-testid={`planet-file-badge-${p.node.id}`}
                  aria-hidden="true"
                >
                  <path d={miniHexPath(0, 0, 9.2)} className="orbit-file-hex-badge" />
                  <text y={3.2} className="orbit-chat-badge-text">
                    {p.fileCount > 9 ? '9+' : p.fileCount}
                  </text>
                </g>
              )}

              {/* Subtle critical-memory indicator dot when context room <= 25% */}
              {criticalMem && !p.conflictFiles.length && (
                <circle
                  cx={(-p.r * 0.78).toFixed(1)}
                  cy={(-p.r * 0.78).toFixed(1)}
                  r={3.8}
                  fill="var(--danger)"
                  stroke="var(--bg)"
                  strokeWidth={1.3}
                  data-testid={`planet-memory-dot-${p.node.id}`}
                >
                  <title>{`Memory low (${planetHealth.memoryPct}%) — consider a fresh handoff`}</title>
                </circle>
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

        {/* Clickable mini-hex file moons fanned around the focused/hovered chat planet (HexMap heat palette) */}
        {inspectorPlanet && activeFileMoons.length > 0 && (() => {
          const fanR = Math.max(68, inspectorPlanet.ringExtentX + 36);
          const lp = inspectorPlanet.labelPlacement;
          const nearTop = inspectorPlanet.y < room.top + 130;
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
              transform={`translate(${inspectorPlanet.x.toFixed(1)} ${inspectorPlanet.y.toFixed(1)})`}
              onMouseEnter={() => enterPlanet(inspectorPlanet.node.id)}
              onMouseLeave={() => leavePlanet(inspectorPlanet.node.id)}
            >
              {activeFileMoons.map((moon, idx) => {
                const a = startA + idx * stepA;
                const mx = fanR * Math.cos(a);
                const my = fanR * Math.sin(a);
                const heatPct = Math.round(32 + moon.warmth * 68);
                const hexFill = `color-mix(in srgb, var(--accent) ${heatPct}%, var(--bg-subtle))`;
                const onRight = Math.cos(a) >= 0;
                const labelX = onRight ? 13 : -13;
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
                      x1={(inspectorPlanet.ringExtentY + 4) * Math.cos(a)}
                      y1={(inspectorPlanet.ringExtentY + 4) * Math.sin(a)}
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
                        className="orbit-file-moon-label"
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
      {!dimmed && miniMap.territories.length > 0 && (
        <div
          data-testid="chat-orbit-minimap"
          style={{ left: room.left, bottom: room.bottom + 14, width: 188, height: 114 }}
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

      {/* Interactive Orbital Focus / Hover Card — single-click locks to show sub-chats & moons; double-click opens chat */}
      {!dimmed && inspectorPlanet && (() => {
        const target = inspectorPlanet;
        const isLocked = focusedPlanet !== null && focusedPlanet.node.id === target.node.id;
        const parentPlanet = target.parentChatId
          ? layout.planets.find((p) => p.node.id === target.parentChatId) ?? null
          : null;
        const cardW = 304;
        const clusterMinX = focusedChildMoons.reduce(
          (acc, m) => Math.min(acc, m.x - m.ringExtentX - (m.labelPlacement === 'left' ? 112 : 18)),
          target.x - target.ringExtentX - (target.labelPlacement === 'left' ? 88 : 0)
        );
        const clusterMaxX = focusedChildMoons.reduce(
          (acc, m) => Math.max(acc, m.x + m.ringExtentX + (m.labelPlacement === 'right' ? 112 : 18)),
          target.x + target.ringExtentX + (target.labelPlacement === 'right' ? 88 : 0)
        );
        const canFitLeft = clusterMinX - cardW - 22 >= room.left + 8;
        const canFitRight = clusterMaxX + 22 + cardW <= layout.width - room.right - 8;
        const preferLeft = target.x > layout.width - 420;
        const placeLeft = preferLeft ? canFitLeft || !canFitRight : !canFitRight && canFitLeft;
        const cardLeft = placeLeft
          ? Math.max(room.left + 12, clusterMinX - cardW - 22)
          : Math.min(layout.width - cardW - room.right - 12, Math.max(room.left + 12, clusterMaxX + 22));
        const estCardH = Math.min(440, Math.max(320, layout.height - room.top - room.bottom - 28));
        const cardTop = Math.min(
          Math.max(room.top + 12, layout.height - estCardH - room.bottom - 14),
          Math.max(room.top + 12, target.y - 110)
        );
        const maxChurn = Math.max(
          1,
          ...(target.node.files ?? []).map((f) => (f.added ?? 0) + (f.removed ?? 0))
        );
        const isRunning = target.node.status === 'running' || target.node.status === 'queued';

        return (
          <div
            data-testid={isLocked ? 'orbit-focused-planet-card' : 'orbit-interactive-popover'}
            onMouseEnter={() => enterPlanet(target.node.id)}
            onMouseLeave={() => {
              if (!isLocked) leavePlanet(target.node.id);
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={{
              left: cardLeft,
              top: cardTop,
              width: cardW,
              maxHeight: `${Math.max(220, layout.height - cardTop - room.bottom - 12)}px`,
            }}
            className="orbit-hover-card pointer-events-auto absolute z-30 overflow-y-auto rounded-[12px] border border-[var(--border)] bg-[var(--bg)]/96 p-3 shadow-2xl backdrop-blur-md [scrollbar-width:thin]"
          >
            {/* Header: Title + age + close when single-click locked */}
            <div className="flex items-start justify-between gap-2">
              <span className="text-[12.5px] font-semibold leading-snug text-[var(--ink)]">{target.title}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                  {formatShortAge(target.node.updatedMinutesAgo)}
                </span>
                {isLocked && (
                  <button
                    type="button"
                    data-testid="orbit-focus-close-btn"
                    onClick={() => setFocusedPlanetId(null)}
                    aria-label="Unfocus planet"
                    className="flex h-5 w-5 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Clean unboxed metadata strip: status · round · agent · tokens · ~$cost */}
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
              <span
                className="font-medium"
                style={
                  target.tone === 'attn'
                    ? { color: 'var(--accent)' }
                    : target.tone === 'done'
                      ? { color: 'var(--ok)' }
                      : target.tone === 'bad'
                        ? { color: 'var(--danger)' }
                        : { color: 'var(--ink)' }
                }
              >
                {target.statusText}
              </span>
              <span aria-hidden="true">·</span>
              <span>{agentName(target.node.agent)}</span>
              {target.totalTokens > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{(target.totalTokens / 1000).toFixed(1)}k tok</span>
                </>
              )}
              {target.estimatedCostUsd > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>~${target.estimatedCostUsd.toFixed(2)}</span>
                </>
              )}
            </div>

            {/* Compact Chat Health CellBars (Memory & On track) */}
            {(() => {
              const popHealth = resolveChatHealth(target.node);
              return (
                <div
                  data-testid="popover-chat-health"
                  className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-[var(--border)]/70 pt-2 text-[10px]"
                >
                  {popHealth.memoryPct !== null && (
                    <div className="flex items-center gap-1.5">
                      <span className="shrink-0 text-[var(--muted)]">Mem</span>
                      <CellBar lit={litCells(popHealth.memoryPct)} tone={memoryTone(popHealth.memoryPct)} />
                      <span className="shrink-0 font-mono tabular-nums text-[var(--ink-secondary)]">
                        {popHealth.memoryPct}%
                      </span>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5">
                    <span className="shrink-0 text-[var(--muted)]">Track</span>
                    <CellBar lit={litCells(popHealth.onTrackPct)} tone={onTrackTone(popHealth.onTrackPct)} />
                    <span className="shrink-0 font-mono tabular-nums text-[var(--ink-secondary)]">
                      {popHealth.onTrackPct}%
                    </span>
                  </div>
                </div>
              );
            })()}

            {parentPlanet && (
              <button
                type="button"
                onClick={() => setFocusedPlanetId(parentPlanet.node.id)}
                className="mt-1 block max-w-full truncate font-mono text-[10px] text-[var(--muted)] hover:text-[var(--accent)] cursor-pointer"
              >
                ↳ from {truncateLabel(parentPlanet.title, 34)}
              </button>
            )}

            {target.conflictFiles.length > 0 && (
              <button
                type="button"
                onClick={() => onResolveConflict?.(target.conflictFiles[0])}
                className="mt-1.5 flex w-full items-center gap-1.5 rounded-[6px] border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-2 py-1 text-left font-mono text-[10px] text-[var(--warning)] hover:bg-[var(--warning)]/16 cursor-pointer"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span className="truncate">Shared conflict: {target.conflictFiles.join(', ')}</span>
              </button>
            )}

            {target.node.summary && (
              <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                {target.node.summary}
              </p>
            )}

            {/* Sub-chats / Child Moons section */}
            {(isLocked || focusedChildMoons.length > 0) && (
              <div
                data-testid="orbit-focused-subchats"
                className="mt-2 space-y-1 border-t border-[var(--border)]/80 pt-2"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    Sub-chats · Moons ({focusedChildMoons.length})
                  </span>
                  {onForkChat && !target.pastKey && (
                    <button
                      type="button"
                      data-testid="orbit-spawn-subchat-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onForkChat(target.node);
                      }}
                      className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      <GitBranch className="h-2.5 w-2.5" />
                      <span>+ Sub-chat</span>
                    </button>
                  )}
                </div>
                {focusedChildMoons.length > 0 ? (
                  <div className="space-y-0.5">
                    {focusedChildMoons.map((moon) => (
                      <div
                        key={`submoon-${moon.node.id}`}
                        className="flex items-center justify-between gap-1.5 rounded-[6px] px-1.5 py-1 hover:bg-[var(--bg-subtle)]"
                      >
                        <button
                          type="button"
                          data-testid={`orbit-subchat-item-${moon.node.id}`}
                          onClick={() => setFocusedPlanetId(moon.node.id)}
                          onDoubleClick={() => {
                            setFocusedPlanetId(null);
                            onOpenChat(moon.node.id, moon.pastKey);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                          title="Click to focus moon · Double-click to open chat"
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{
                              backgroundColor:
                                moon.tone === 'attn'
                                  ? 'var(--accent)'
                                  : moon.tone === 'done'
                                    ? 'var(--ok)'
                                    : moon.tone === 'bad'
                                      ? 'var(--danger)'
                                      : 'var(--ink)',
                            }}
                          />
                          <span className="truncate text-[11px] font-medium text-[var(--ink)]">{moon.title}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFocusedPlanetId(null);
                            onOpenChat(moon.node.id, moon.pastKey);
                          }}
                          className="shrink-0 font-mono text-[9.5px] text-[var(--muted)] hover:text-[var(--accent)] cursor-pointer"
                        >
                          Open →
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[10.5px] text-[var(--muted)]">
                    No sub-chats orbiting yet — fork one or double-click planet to open.
                  </p>
                )}
              </div>
            )}

            {/* Touched files list with proportional +add/-del micro-bars — click opens Artifact Viewer */}
            {target.node.files.length > 0 && (
              <div className="mt-2 space-y-1 border-t border-[var(--border)] pt-2">
                {target.node.files.slice(0, 4).map((f) => {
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
                        if (onPreviewFile) onPreviewFile(f.path, target.node);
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
                {target.node.files.length > 4 && (
                  <div className="px-1.5 font-mono text-[10px] text-[var(--muted)]">
                    +{target.node.files.length - 4} more files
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
                  setFocusedPlanetId(null);
                  onOpenChat(target.node.id, target.pastKey);
                }}
                title="Double-click planet to open directly"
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
                  setFocusedPlanetId(null);
                  onOpenChat(target.node.id, target.pastKey);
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
                    const firstPart = resolveChatTerritoryIds(target.node, graph)[0];
                    if (firstPart && onOpenTerritory) onOpenTerritory(firstPart);
                    else onOpenFiles();
                  }}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <FolderGit2 className="h-3 w-3" />
                  <span>Files</span>
                </button>
              )}
              {onForkChat && !target.pastKey && (
                <button
                  type="button"
                  data-testid="popover-action-fork"
                  onClick={(e) => {
                    e.stopPropagation();
                    onForkChat(target.node);
                  }}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <GitBranch className="h-3 w-3" />
                  <span>Fork</span>
                </button>
              )}
              {onReadChat && (
                <button
                  type="button"
                  data-testid="popover-action-read"
                  onClick={(e) => {
                    e.stopPropagation();
                    onReadChat(target.node);
                  }}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)]/60 hover:text-[var(--accent)] cursor-pointer"
                >
                  <BookOpen className="h-3 w-3" />
                  <span>Read</span>
                </button>
              )}
              {onFreshChat && !target.pastKey && (
                <button
                  type="button"
                  data-testid="popover-action-fresh"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFocusedPlanetId(null);
                    onFreshChat(target.node);
                  }}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--accent)]/35 bg-[var(--accent-subtle)] px-2 py-1 text-[10.5px] font-medium text-[var(--accent)] transition-colors hover:border-[var(--accent)] cursor-pointer"
                >
                  <span>Fresh chat →</span>
                </button>
              )}
              {isRunning && onStopChat && !target.node.source && (
                <button
                  type="button"
                  data-testid="popover-action-stop"
                  onClick={(e) => {
                    e.stopPropagation();
                    onStopChat(target.node);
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
