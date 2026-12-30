import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, FolderGit2, GitBranch, MessageSquarePlus, Sparkles } from 'lucide-react';
import { resolveChatHealth } from '../engine/chatHealth';
import {
  computeProjectsOrbitLayout,
  type ProjectOrbitInput,
  type ProjectPlanet,
} from '../engine/projectsOrbitLayout';
import type { ChatOrbTone } from '../engine/chatOrbitLayout';
import { buildPlanetWrapRing } from '../engine/planetRingGeometry';
import { litCells, memoryTone, onTrackTone } from '../engine/usage';
import { formatShortAge, type WorkNode } from '../engine/workGraph';
import { CellBar } from './CellBar';
import { CosmicDefs, CosmicStarfield, truncateLabel } from './CosmicDefs';

export interface ProjectsWorkspaceViewProps {
  title: string;
  repos: readonly ProjectOrbitInput[];
  looseChats: readonly WorkNode[];
  metaChats: readonly WorkNode[];
  room: { left: number; top: number; right: number; bottom: number };
  dimmed?: boolean;
  onOpenRepo: (repoId: string) => void;
  /** Clicking a repo planet zooms into its live 3D repo hero + Project Overview Field Note. */
  onInspectRepo?: (repoId: string) => void;
  onOpenRepoFiles: (repoId: string) => void;
  onOpenRepoChat: (repoId: string, chatId: string) => void;
  onOpenLooseChat: (chatId: string) => void;
  onOpenInbox: () => void;
  onOpenMetaChat: (chatId: string) => void;
  onContextMenuRepo?: (e: React.MouseEvent, repo: ProjectPlanet) => void;
}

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

const RING_STROKE = {
  ok: '#6FB592',
  bad: '#E06C65',
  now: 'var(--ink)',
  attn: '#D97757',
};

const TONE_DOT: Record<ChatOrbTone, string> = {
  live: 'var(--ink)',
  attn: 'var(--accent)',
  bad: 'var(--danger)',
  done: 'var(--ok)',
  calm: 'var(--muted)',
};

export function ProjectsWorkspaceView({
  title,
  repos,
  looseChats,
  metaChats,
  room,
  dimmed = false,
  onOpenRepo,
  onInspectRepo,
  onOpenRepoFiles,
  onOpenRepoChat,
  onOpenLooseChat,
  onOpenInbox,
  onOpenMetaChat,
  onContextMenuRepo,
}: ProjectsWorkspaceViewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 740 });
  const [hoveredRepoId, setHoveredRepoId] = useState<string | null>(null);
  const [hoveredLooseId, setHoveredLooseId] = useState<string | null>(null);
  const leaveTimerRef = useRef<number | null>(null);

  const cancelLeave = () => {
    if (leaveTimerRef.current) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const scheduleLeave = () => {
    cancelLeave();
    leaveTimerRef.current = window.setTimeout(() => {
      setHoveredRepoId(null);
      setHoveredLooseId(null);
      leaveTimerRef.current = null;
    }, 180);
  };

  useEffect(() => () => cancelLeave(), []);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 120 && r.height > 120) {
        setSize({ width: Math.round(r.width), height: Math.round(r.height) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(
    () => computeProjectsOrbitLayout(repos, looseChats, metaChats, size.width, size.height, room),
    [repos, looseChats, metaChats, size.width, size.height, room]
  );

  const hoveredRepo = hoveredRepoId
    ? layout.planets.find((p) => p.repoId === hoveredRepoId) ?? null
    : null;
  const hoveredLoose = hoveredLooseId
    ? layout.driftingStars.find((s) => s.node.id === hoveredLooseId) ?? null
    : null;

  const connectedRepos = useMemo(() => {
    const s = new Set<string>();
    if (!hoveredRepoId) return s;
    s.add(hoveredRepoId);
    for (const l of layout.links) {
      if (l.fromId === hoveredRepoId) s.add(l.toId);
      if (l.toId === hoveredRepoId) s.add(l.fromId);
    }
    return s;
  }, [hoveredRepoId, layout.links]);

  const { core } = layout;
  const textX = layout.width - room.right - 24;

  // Smart popover positioning so it never clips off edges
  const repoPopoverPos = useMemo(() => {
    if (!hoveredRepo) return null;
    const cardW = 286;
    const cardH = 228;
    const rightSpace = layout.width - room.right - (hoveredRepo.x + hoveredRepo.r * 1.9 + 22);
    const left =
      rightSpace >= cardW
        ? hoveredRepo.x + hoveredRepo.r * 1.9 + 18
        : Math.max(room.left + 14, hoveredRepo.x - hoveredRepo.r * 1.9 - cardW - 18);
    const top = Math.min(
      layout.height - room.bottom - cardH - 12,
      Math.max(room.top + 16, hoveredRepo.y - 68)
    );
    return { left, top };
  }, [hoveredRepo, layout.height, layout.width, room]);

  return (
    <div
      ref={boxRef}
      data-testid="projects-workspace-view"
      className={`cosmic-canvas absolute inset-0 z-10 overflow-clip select-none transition-opacity duration-200 ${
        dimmed ? 'pointer-events-none opacity-35' : ''
      }`}
    >
      <svg
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="orbit-enter absolute inset-0 h-full w-full"
        role="img"
        aria-label={`${title} workspace overview`}
      >
        <CosmicDefs />
        <CosmicStarfield width={layout.width} height={layout.height} count={160} seed={4201} />

        {/* Orbital arcs */}
        <g aria-hidden="true">
          {layout.arcs.map((arc) => {
            const labelY = Math.max(room.top + 56, 70);
            const lx = core.cx - Math.sqrt(Math.max(0, arc.radius * arc.radius - (core.cy - labelY) ** 2));
            return (
              <g key={arc.id}>
                <circle
                  cx={core.cx}
                  cy={core.cy}
                  r={arc.radius}
                  className={`orbit-arc${arc.kind === 'active' ? ' is-core' : ''}`}
                />
                {lx > room.left + 120 && lx < core.edgeX - 32 ? (
                  <text x={lx} y={labelY - 8} className="orbit-arc-label">
                    {arc.kind === 'active' ? 'ACTIVE REPOS' : 'QUIET REPOS'}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>

        {/* Cross-repo relationship arcs (illuminated on hover, calm at rest) */}
        <g aria-hidden="true">
          {layout.links.map((l) => {
            const lit = hoveredRepoId !== null && (l.fromId === hoveredRepoId || l.toId === hoveredRepoId);
            if (!lit && hoveredRepoId !== null) return null;
            return (
              <path
                key={l.id}
                d={`M${l.x1.toFixed(1)} ${l.y1.toFixed(1)} Q${l.cx.toFixed(1)} ${l.cy.toFixed(1)} ${l.x2.toFixed(1)} ${l.y2.toFixed(1)}`}
                strokeWidth={lit ? 1.7 : 0.9}
                strokeDasharray={l.kind === 'topic' ? '3 5' : undefined}
                className={lit ? 'orbit-edge is-out' : 'orbit-edge is-rest'}
              />
            );
          })}
        </g>

        {/* Right giant Workspace Core semicircle (`~/Github` overview — `Projects` lives once in top breadcrumb) */}
        <g>
          <circle cx={core.cx} cy={core.cy} r={core.r * 1.44} fill="url(#cos-halo-warm)" opacity=".38" aria-hidden="true" />
          <circle cx={core.cx} cy={core.cy} r={core.r} fill="url(#cos-sun)" />
          <text x={textX} y={core.cy - 34} className="orbit-sun-back">
            WORKSPACE
          </text>
          <text x={textX} y={core.cy - 2} className="orbit-sun-title">
            ~/Github
          </text>
          <text x={textX} y={core.cy + 24} className="orbit-sun-about">
            {`${layout.summary.repoCount} repos · ${layout.summary.activeRepos} active`}
          </text>
          <text x={textX} y={core.cy + 46} className="orbit-sun-meta">
            {layout.summary.waitingTotal > 0
              ? `${layout.summary.waitingTotal} waiting · ${layout.summary.looseCount} unplaced`
              : `${layout.summary.looseCount} unplaced`}
          </text>
        </g>

        {/* Portfolio-level meta-chats orbiting beside the Core */}
        {layout.metaSatellites.map((sat) => (
          <g
            key={sat.node.id}
            transform={`translate(${sat.x.toFixed(1)} ${sat.y.toFixed(1)})`}
            role="button"
            tabIndex={0}
            data-testid={`meta-chat-sat-${sat.node.id}`}
            onClick={() => onOpenMetaChat(sat.node.id)}
            className="cursor-pointer"
          >
            <circle r={sat.r * 2.5} fill={TONE_HALO[sat.tone]} opacity={0.65} />
            <circle r={sat.r} fill={TONE_FILL[sat.tone]} stroke="var(--bg)" strokeWidth={1.2} />
            <text x={-14} y={3} textAnchor="end" className="orbit-label-moon">
              {truncateLabel(sat.node.title, 22)}
            </text>
          </g>
        ))}

        {/* Drifting / Unplaced Loose Chats Constellation on outer left sky */}
        {layout.driftingStars.length > 0 ? (
          <g data-testid="projects-drifting-cluster">
            <circle
              cx={layout.driftingCenter.x}
              cy={layout.driftingCenter.y}
              r={layout.driftingCenter.r * 1.15}
              fill="none"
              stroke="var(--border)"
              strokeDasharray="2 6"
              strokeOpacity={0.55}
            />
            {layout.driftingStars.map((s, idx) => {
              const next = layout.driftingStars[idx + 1];
              return next ? (
                <line
                  key={`dl-${s.node.id}`}
                  x1={s.x.toFixed(1)}
                  y1={s.y.toFixed(1)}
                  x2={next.x.toFixed(1)}
                  y2={next.y.toFixed(1)}
                  className="sky-line"
                />
              ) : null;
            })}
            {layout.driftingStars.map((s) => {
              const isHov = hoveredLooseId === s.node.id;
              return (
                <g
                  key={s.node.id}
                  role="button"
                  tabIndex={0}
                  data-testid={`drifting-loose-${s.node.id}`}
                  className="cursor-pointer"
                  onMouseEnter={() => {
                    cancelLeave();
                    setHoveredRepoId(null);
                    setHoveredLooseId(s.node.id);
                  }}
                  onMouseLeave={scheduleLeave}
                  onClick={() => onOpenLooseChat(s.node.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenLooseChat(s.node.id);
                    }
                  }}
                >
                  <circle cx={s.x} cy={s.y} r={16} fill="transparent" />
                  <circle cx={s.x} cy={s.y} r={s.r * (isHov ? 3.2 : 2.3)} fill={TONE_HALO[s.tone]} opacity={isHov ? 0.85 : 0.55} />
                  <circle cx={s.x} cy={s.y} r={s.r} fill={TONE_DOT[s.tone]} />
                  {isHov ? (
                    <circle cx={s.x} cy={s.y} r={s.r + 5} className="sky-select-ring" />
                  ) : null}
                </g>
              );
            })}
            <g
              role="button"
              tabIndex={0}
              onClick={onOpenInbox}
              className="cursor-pointer"
            >
              <text
                x={layout.driftingCenter.x}
                y={layout.driftingCenter.y + layout.driftingCenter.r * 1.48}
                textAnchor="middle"
                className="orbit-arc-label"
              >
                {`UNPLACED · ${layout.summary.looseCount} LOOSE`}
              </text>
              <text
                x={layout.driftingCenter.x}
                y={layout.driftingCenter.y + layout.driftingCenter.r * 1.48 + 14}
                textAnchor="middle"
                className="orbit-label-age"
              >
                Fits nowhere yet →
              </text>
            </g>
          </g>
        ) : null}

        {/* Git Repository Planets */}
        {layout.planets.map((p) => {
          const isHov = hoveredRepoId === p.repoId;
          const isDim = hoveredRepoId !== null && !connectedRepos.has(p.repoId);
          const ringGeo = buildPlanetWrapRing(p.r, p.loopSteps, {
            round: p.waitingCount > 1 ? 2 : 1,
            needsYou: p.waitingCount > 0,
            tiltDeg: -17,
          });

          return (
            <g
              key={p.repoId}
              transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
              role="button"
              tabIndex={0}
              data-testid={`project-planet-${p.repoId}`}
              aria-label={`Open project ${p.displayName} (${p.statusHint})`}
              className={`orbit-body${isDim ? ' is-dim' : ''}`}
              onMouseEnter={() => {
                cancelLeave();
                setHoveredLooseId(null);
                setHoveredRepoId(p.repoId);
              }}
              onMouseLeave={scheduleLeave}
              onFocus={() => setHoveredRepoId(p.repoId)}
              onClick={() => (onInspectRepo ? onInspectRepo(p.repoId) : onOpenRepo(p.repoId))}
              onDoubleClick={() => onOpenRepo(p.repoId)}
              onContextMenu={(e) => onContextMenuRepo?.(e, p)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (onInspectRepo) onInspectRepo(p.repoId);
                  else onOpenRepo(p.repoId);
                }
              }}
            >
              {/* Atmospheric glow */}
              <circle
                r={p.r * (isHov ? 2.5 : 2.0)}
                fill={TONE_HALO[p.tone]}
                className={p.runningCount > 0 ? 'orbit-pulse' : undefined}
              />

              {/* Back Saturn-wrap arcs */}
              <g aria-hidden="true">
                <path d={ringGeo.backTrackPath} className="orbit-wrap-track is-back" />
                {ringGeo.segments.map((seg) =>
                  seg.backPath ? (
                    <path
                      key={`pb-${seg.index}`}
                      d={seg.backPath}
                      fill="none"
                      stroke={RING_STROKE[seg.state]}
                      strokeWidth={1.9}
                      strokeLinecap="round"
                      strokeOpacity={0.62}
                    />
                  ) : null
                )}
              </g>

              {/* Shaded Repo Planet Sphere */}
              <circle r={p.r} fill={TONE_FILL[p.tone]} />

              {isHov ? (
                <ellipse
                  rx={ringGeo.rx + 4}
                  ry={ringGeo.ry + 3}
                  transform={`rotate(${ringGeo.tiltDeg})`}
                  className="orbit-ring-select"
                />
              ) : null}

              {/* Front Saturn-wrap arcs */}
              <g aria-hidden="true">
                <path d={ringGeo.frontTrackPath} className="orbit-wrap-track" />
                {ringGeo.segments.map((seg) =>
                  seg.frontPath ? (
                    <path
                      key={`pf-${seg.index}`}
                      d={seg.frontPath}
                      fill="none"
                      stroke={RING_STROKE[seg.state]}
                      strokeWidth={2.1}
                      strokeLinecap="round"
                    />
                  ) : null
                )}
              </g>

              {/* Waiting badge tucked cleanly on shoulder only if waiting > 0 */}
              {p.waitingCount > 0 ? (
                <g transform={`translate(${(p.r * 0.88).toFixed(1)} ${(-p.r * 0.85).toFixed(1)})`} aria-hidden="true">
                  <circle r={7} fill="var(--accent)" stroke="var(--bg)" strokeWidth={1.5} />
                  <text y={3} textAnchor="middle" fill="#fff" fontSize="8.5" fontWeight="700" fontFamily="var(--font-mono)">
                    {p.waitingCount}
                  </text>
                </g>
              ) : null}

              {/* Rest-state minimalism: repo name always crisp; secondary status/git details quiet or on hover */}
              <text
                x={0}
                y={p.r + 18}
                textAnchor="middle"
                className="orbit-label-main"
              >
                {truncateLabel(p.displayName, 24)}
              </text>
              {(isHov || p.waitingCount > 0 || p.runningCount > 0 || p.failedCount > 0) ? (
                <text
                  x={0}
                  y={p.r + 32}
                  textAnchor="middle"
                  className="orbit-label-about"
                  style={
                    p.waitingCount > 0
                      ? { fill: 'var(--accent)' }
                      : p.failedCount > 0
                        ? { fill: 'var(--danger)' }
                        : undefined
                  }
                >
                  {p.statusHint}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>

      {/* Interactive Repo Popover */}
      {!dimmed && hoveredRepo && repoPopoverPos ? (
        <div
          style={{ left: repoPopoverPos.left, top: repoPopoverPos.top }}
          onMouseEnter={cancelLeave}
          onMouseLeave={scheduleLeave}
          data-testid="project-planet-popover"
          className="orbit-hover-card pointer-events-auto absolute z-30 w-[286px] rounded-[12px] border border-[var(--border)] bg-[var(--bg)]/95 p-3 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold text-[var(--ink)]">
                {hoveredRepo.displayName}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10.5px] text-[var(--muted)] tabular-nums">
                <GitBranch size={11} />
                <span>{hoveredRepo.gitBranch}</span>
                {hoveredRepo.gitDirtyCount > 0 ? (
                  <span className="text-[var(--warning)]">· {hoveredRepo.gitDirtyCount} dirty</span>
                ) : null}
                {hoveredRepo.gitAheadCount > 0 ? (
                  <span className="text-[var(--ok)]">· ↑{hoveredRepo.gitAheadCount}</span>
                ) : null}
              </div>
            </div>
            <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)] tabular-nums">
              {hoveredRepo.totalNodes} chat{hoveredRepo.totalNodes === 1 ? '' : 's'}
            </span>
          </div>

          {hoveredRepo.nodes.length > 0 ? (() => {
            const worstHealth = hoveredRepo.nodes
              .map((n) => resolveChatHealth(n))
              .sort((a, b) => (a.memoryPct ?? 100) - (b.memoryPct ?? 100))[0];
            return (
              <>
                {worstHealth && (
                  <div className="mt-2 space-y-1 border-t border-[var(--border)]/70 pt-2">
                    {worstHealth.memoryPct !== null && (
                      <div className="flex items-center justify-between gap-2 text-[10.5px]">
                        <span className="text-[var(--muted)]">Lowest memory</span>
                        <div className="flex items-center gap-1.5">
                          <div className="w-[64px]">
                            <CellBar lit={litCells(worstHealth.memoryPct)} tone={memoryTone(worstHealth.memoryPct)} />
                          </div>
                          <span className="w-[26px] text-right font-mono text-[10px] tabular-nums text-[var(--ink-secondary)]">
                            {worstHealth.memoryPct}%
                          </span>
                        </div>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="text-[var(--muted)]">On track</span>
                      <div className="flex items-center gap-1.5">
                        <div className="w-[64px]">
                          <CellBar lit={litCells(worstHealth.onTrackPct)} tone={onTrackTone(worstHealth.onTrackPct)} />
                        </div>
                        <span className="w-[26px] text-right font-mono text-[10px] tabular-nums text-[var(--ink-secondary)]">
                          {worstHealth.onTrackPct}%
                        </span>
                      </div>
                    </div>
                  </div>
                )}
                <div className="mt-2 space-y-1 border-t border-[var(--border)]/80 pt-2">
                  {hoveredRepo.nodes.slice(0, 3).map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => onOpenRepoChat(hoveredRepo.repoId, n.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-[6px] px-1.5 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span className="truncate">{n.title}</span>
                      <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">
                        {formatShortAge(n.updatedMinutesAgo)}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            );
          })() : (
            <p className="mt-2 border-t border-[var(--border)]/80 pt-2 text-[11.5px] text-[var(--muted)]">
              Quiet repo — click to inspect its README or open its HexMap.
            </p>
          )}

          <div className="mt-2.5 flex items-center gap-1.5 border-t border-[var(--border)]/80 pt-2">
            <button
              type="button"
              onClick={() => onOpenRepo(hoveredRepo.repoId)}
              className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-[6px] bg-[var(--accent)] px-2 text-[11.5px] font-medium text-white hover:opacity-90 cursor-pointer"
            >
              <MessageSquarePlus size={12} />
              Open project
            </button>
            {onInspectRepo ? (
              <button
                type="button"
                data-testid="project-popover-read-btn"
                onClick={() => onInspectRepo(hoveredRepo.repoId)}
                className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[11.5px] font-medium text-[var(--ink)] hover:border-[var(--accent)]/60 hover:text-[var(--accent)] cursor-pointer"
              >
                <BookOpen size={12} />
                Read
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onOpenRepoFiles(hoveredRepo.repoId)}
              className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <FolderGit2 size={12} />
              Files
            </button>
          </div>
        </div>
      ) : null}

      {/* Loose Drifting Star Quick Card */}
      {!dimmed && hoveredLoose ? (
        <div
          style={{
            left: Math.min(layout.width - 260, hoveredLoose.x + 18),
            top: Math.max(room.top + 16, Math.min(layout.height - room.bottom - 120, hoveredLoose.y - 26)),
          }}
          onMouseEnter={cancelLeave}
          onMouseLeave={scheduleLeave}
          className="orbit-hover-card pointer-events-auto absolute z-30 w-[238px] rounded-[10px] border border-[var(--border)] bg-[var(--bg)]/95 p-2.5 shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-[0.08em] text-[var(--muted)]">
            <Sparkles size={11} className="text-[var(--accent)]" />
            <span>Unplaced · Loose chat</span>
          </div>
          <div className="mt-1 text-[12.5px] font-semibold text-[var(--ink)]">{hoveredLoose.node.title}</div>
          {hoveredLoose.node.summary ? (
            <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--ink-secondary)]">
              {hoveredLoose.node.summary}
            </p>
          ) : null}
          <div className="mt-2 flex items-center justify-between text-[11px]">
            <span className="font-mono text-[10px] text-[var(--muted)]">
              {formatShortAge(hoveredLoose.node.updatedMinutesAgo)}
            </span>
            <button
              type="button"
              onClick={() => onOpenLooseChat(hoveredLoose.node.id)}
              className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
            >
              Open →
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
