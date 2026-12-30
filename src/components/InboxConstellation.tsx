import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Eye, Sparkles } from 'lucide-react';
import { isCriticalMemoryHealth, resolveChatHealth } from '../engine/chatHealth';
import { computeSkyLayout, type SkyChatEntry, type SkyConstellation, type StarTone } from '../engine/constellationLayout';
import { litCells, memoryTone, onTrackTone } from '../engine/usage';
import { formatShortAge, liesBack, type WorkNode } from '../engine/workGraph';
import { CellBar } from './CellBar';
import { CosmicDefs, CosmicStarfield, miniHexPath, truncateLabel } from './CosmicDefs';

export interface InboxConstellationProps {
  chats: readonly SkyChatEntry[];
  pickedChatId: string | null;
  room: { left: number; top: number; right: number; bottom: number };
  onOpenChat: (chatId: string, pastKey?: string) => void;
  onPreviewArtifact?: (filePath: string, chatId: string, diffText?: string) => void;
  onReadChat?: (node: WorkNode) => void;
  onFreshChat?: (node: WorkNode) => void;
  /** True while dimmed behind an open split chat — hides floating chrome like the filter pill. */
  dimmed?: boolean;
}

type SkyFilter = 'all' | 'constellations' | 'docx' | 'diff' | 'active';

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

const DOCX_PATH_RE = /\.(docx|doc)(\b|$)/i;

function chatHasDocx(c: SkyConstellation): boolean {
  if (c.artifacts.some((a) => DOCX_PATH_RE.test(a.label))) return true;
  if (c.node.files.some((f) => DOCX_PATH_RE.test(f.path))) return true;
  return (c.node.rawLog ?? []).some((m) => DOCX_PATH_RE.test(m.content));
}

function resolveArtifactPath(c: SkyConstellation, artifactLabel: string): string {
  const fileMatch = c.node.files.find(
    (f) => f.path === artifactLabel || f.path.endsWith(`/${artifactLabel}`)
  );
  if (fileMatch) return fileMatch.path;
  // Look inside user messages for an uploaded attachment path ending with this label
  for (const m of c.node.rawLog ?? []) {
    for (const line of m.content.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('/') && trimmed.toLowerCase().includes(artifactLabel.toLowerCase())) {
        return trimmed;
      }
    }
  }
  return artifactLabel;
}

function breakdownLabel(c: SkyConstellation): string {
  const parts: string[] = [];
  if (c.breakdown.files) parts.push(`${c.breakdown.files} file${c.breakdown.files === 1 ? '' : 's'}`);
  if (c.breakdown.diffs) parts.push(`${c.breakdown.diffs} diff${c.breakdown.diffs === 1 ? '' : 's'}`);
  if (c.breakdown.checks) parts.push(`${c.breakdown.checks} check${c.breakdown.checks === 1 ? '' : 's'}`);
  if (c.breakdown.subchats) parts.push(`${c.breakdown.subchats} sub-chat${c.breakdown.subchats === 1 ? '' : 's'}`);
  if (c.breakdown.outputs) parts.push(`${c.breakdown.outputs} repl${c.breakdown.outputs === 1 ? 'y' : 'ies'}`);
  return parts.join(' · ') || '1 star · quick note';
}

export function InboxConstellation({
  chats,
  pickedChatId,
  room,
  onOpenChat,
  onPreviewArtifact,
  onReadChat,
  onFreshChat,
  dimmed = false,
}: InboxConstellationProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1200, height: 740 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<SkyFilter>('all');
  const hideTimerRef = useRef<number | null>(null);

  const scheduleHide = () => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      setHoveredId(null);
      hideTimerRef.current = null;
    }, 180);
  };

  const cancelHide = () => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!focusedId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFocusedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedId]);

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

  const fullSky = useMemo(
    () => computeSkyLayout(chats, size.width, size.height, room),
    [chats, room, size.height, size.width]
  );

  const filterCounts = useMemo(() => {
    let docx = 0;
    let diff = 0;
    for (const c of fullSky.constellations) {
      if (chatHasDocx(c)) docx++;
      if (c.breakdown.diffs > 0) diff++;
    }
    return {
      total: fullSky.summary.total,
      constellations: fullSky.summary.constellations,
      active: fullSky.summary.active,
      docx,
      diff,
    };
  }, [fullSky]);

  const filtered = useMemo(() => {
    if (filter === 'all') return chats;
    const matchedIds = new Set(
      fullSky.constellations
        .filter((c) => {
          if (filter === 'active') return c.tone === 'live' || c.tone === 'attn' || c.tone === 'bad';
          if (filter === 'constellations') return c.isConstellation;
          if (filter === 'docx') return chatHasDocx(c);
          if (filter === 'diff') return c.breakdown.diffs > 0;
          return true;
        })
        .map((c) => c.node.id)
    );
    return chats.filter((e) => matchedIds.has(e.node.id));
  }, [chats, filter, fullSky.constellations]);

  const sky = useMemo(
    () => (filter === 'all' ? fullSky : computeSkyLayout(filtered, size.width, size.height, room)),
    [filter, filtered, fullSky, room, size.height, size.width]
  );

  const activeId = focusedId ?? hoveredId;
  const hovered = activeId ? sky.constellations.find((c) => c.node.id === activeId) ?? null : null;
  const connectedIds = useMemo(() => {
    if (!activeId) return new Set<string>();
    const set = new Set<string>([activeId]);
    for (const b of sky.bridges) {
      if (b.fromId === activeId) set.add(b.toId);
      if (b.toId === activeId) set.add(b.fromId);
    }
    return set;
  }, [activeId, sky.bridges]);

  // Smart-flip hover card so it never clips off the right edge
  const hoverCardPos = useMemo(() => {
    if (!hovered) return null;
    const cardW = 276;
    const cardH = 210;
    const rightSpace = sky.width - room.right - (hovered.cx + Math.min(82, hovered.spread * 0.5) + 18);
    const left =
      rightSpace >= cardW
        ? hovered.cx + Math.min(82, hovered.spread * 0.5) + 18
        : Math.max(room.left + 12, hovered.cx - Math.min(82, hovered.spread * 0.5) - cardW - 18);
    const top = Math.min(
      sky.height - cardH - room.bottom - 16,
      Math.max(room.top + 16, hovered.cy - 44)
    );
    return { left, top };
  }, [hovered, room.bottom, room.left, room.right, room.top, sky.height, sky.width]);

  return (
    <div
      ref={boxRef}
      className="cosmic-canvas sky-map absolute inset-0 z-10 overflow-clip select-none"
      data-testid="inbox-constellation"
    >
      <svg
        width={sky.width}
        height={sky.height}
        viewBox={`0 0 ${sky.width} ${sky.height}`}
        className="orbit-enter absolute inset-0 h-full w-full"
        role="img"
        aria-label="Inbox constellation sky"
        onClick={() => {
          if (focusedId) setFocusedId(null);
        }}
      >
        <CosmicDefs />
        <CosmicStarfield width={sky.width} height={sky.height} count={180} seed={90210} />

        {/* Sky bridges between related constellations */}
        <g aria-hidden="true">
          {sky.bridges.map((b) => {
            const lit = activeId !== null && (b.fromId === activeId || b.toId === activeId);
            if (!lit && activeId !== null) return null;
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
          const isHovered = activeId === c.node.id;
          const isPicked = pickedChatId === c.node.id;
          const isDim = activeId !== null && !connectedIds.has(c.node.id);
          const color = TONE_COLOR[c.tone];
          const anchor = c.stars[0];
          const haloR = (c.tier === 3 ? 38 : c.tier === 2 ? 26 : 16) * (isHovered || isPicked ? 1.28 : 1);

          return (
            <g
              key={c.node.id}
              role="button"
              tabIndex={0}
              data-testid={`sky-star-${c.node.id}`}
              aria-label={`Inspect ${c.title} (${breakdownLabel(c)}) — double-click to open`}
              className={`sky-constellation${isHovered || isPicked ? ' is-lit' : ''}${isDim ? ' is-dim' : ''}${liesBack(c.pastKey, c.node.status) ? ' is-archived' : ''}`}
              onMouseEnter={() => {
                cancelHide();
                setHoveredId(c.node.id);
              }}
              onMouseLeave={() => scheduleHide()}
              onClick={(e) => {
                e.stopPropagation();
                setFocusedId((cur) => (cur === c.node.id ? null : c.node.id));
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setFocusedId(null);
                onOpenChat(c.node.id, c.pastKey);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (focusedId === c.node.id) {
                    setFocusedId(null);
                    onOpenChat(c.node.id, c.pastKey);
                  } else {
                    setFocusedId(c.node.id);
                  }
                } else if (e.key === ' ') {
                  e.preventDefault();
                  setFocusedId((cur) => (cur === c.node.id ? null : c.node.id));
                }
              }}
            >
              <circle cx={c.cx} cy={c.cy} r={Math.max(24, c.spread * 0.78)} fill="transparent" />

              {c.isConstellation ? (
                <circle
                  cx={anchor.x}
                  cy={anchor.y}
                  r={c.spread * 0.85}
                  fill={TONE_HALO[c.tone]}
                  opacity={isHovered || isPicked ? 0.42 : 0.18}
                />
              ) : null}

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

              {c.tier === 3 ? (
                <g transform={`translate(${anchor.x.toFixed(1)} ${anchor.y.toFixed(1)})`} aria-hidden="true" opacity={isHovered ? 0.92 : 0.62}>
                  <line x1={-16} y1={0} x2={16} y2={0} stroke={color} strokeWidth={0.9} strokeOpacity={0.75} />
                  <line x1={0} y1={-16} x2={0} y2={16} stroke={color} strokeWidth={0.9} strokeOpacity={0.75} />
                </g>
              ) : null}

              {/* Artifact nodes: Files/Diffs = clickable mini hexagons opening ArtifactViewer directly! */}
              {c.stars.slice(1).map((s) => {
                const isArtifactHex = s.kind === 'file' || s.kind === 'diff';
                const resolvedPath = isArtifactHex ? resolveArtifactPath(c, s.label) : '';
                return (
                  <g
                    key={s.id}
                    data-testid={isArtifactHex ? `sky-artifact-${s.id}` : undefined}
                    className={isArtifactHex && onPreviewArtifact ? 'cursor-pointer' : undefined}
                    onClick={
                      isArtifactHex && onPreviewArtifact
                        ? (e) => {
                            e.stopPropagation();
                            onPreviewArtifact(resolvedPath, c.node.id, c.node.diff);
                          }
                        : undefined
                    }
                  >
                    <title>{isArtifactHex ? `Preview ${s.label}` : s.label}</title>
                    <circle
                      cx={s.x}
                      cy={s.y}
                      r={Math.max(11, s.r * 2.8)}
                      fill={TONE_HALO[s.kind === 'subchat' ? 'attn' : s.kind === 'check' ? 'done' : 'calm']}
                      opacity={isHovered ? 0.72 : 0.42}
                    />
                    {isArtifactHex ? (
                      <path
                        d={miniHexPath(s.x, s.y, s.r * 1.48)}
                        fill={
                          DOCX_PATH_RE.test(s.label)
                            ? '#8EB8FF'
                            : s.kind === 'diff'
                              ? '#FFE4B5'
                              : '#F2F1EA'
                        }
                        stroke="var(--bg)"
                        strokeWidth={0.8}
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
                );
              })}

              <circle cx={anchor.x} cy={anchor.y} r={anchor.r} fill={color} />
              {isCriticalMemoryHealth(resolveChatHealth(c.node)) && (
                <circle
                  cx={anchor.x - anchor.r - 3}
                  cy={anchor.y - anchor.r - 1}
                  r={3.2}
                  fill="var(--danger)"
                  stroke="var(--bg)"
                  strokeWidth={1.1}
                />
              )}
              {(isPicked || isHovered) ? (
                <circle cx={anchor.x} cy={anchor.y} r={anchor.r + 7} className="sky-select-ring" />
              ) : null}

              <text
                x={anchor.x}
                y={anchor.y + anchor.r + 16}
                className={c.tier === 3 ? 'sky-label-major' : c.tier === 2 ? 'sky-label-mid' : 'sky-label-minor'}
              >
                {truncateLabel(c.title, c.tier === 3 ? 28 : 22)}
              </text>
              {(c.isConstellation || isHovered) ? (
                <text x={anchor.x} y={anchor.y + anchor.r + 29} className="sky-label-meta">
                  {c.artifactCount > 0 ? `${c.artifactCount} artifact${c.artifactCount === 1 ? '' : 's'} · ` : ''}
                  {formatShortAge(c.node.updatedMinutesAgo)}
                </text>
              ) : null}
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
          {filterCounts.total === 0
            ? 'Clear sky — start a note or task below to light a star'
            : `${filterCounts.total} chat${filterCounts.total === 1 ? '' : 's'} · ${filterCounts.constellations} constellation${filterCounts.constellations === 1 ? '' : 's'}${filterCounts.docx > 0 ? ` · ${filterCounts.docx} with .docx` : ''}${filterCounts.active > 0 ? ` · ${filterCounts.active} active` : ''}`}
        </p>
      </header>

      {/* Bottom-right artifact & status filter pill */}
      {!dimmed && filterCounts.total > 0 ? (
        <div
          style={{ right: room.right, bottom: room.bottom + 14 }}
          data-testid="inbox-filter-bar"
          className="absolute z-20 flex items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--bg)]/84 p-0.5 text-[11px] backdrop-blur-md"
        >
          {(
            [
              ['all', `All ${filterCounts.total}`],
              ['constellations', `Constellations ${filterCounts.constellations}`],
              ...(filterCounts.docx > 0 ? ([['docx', `Has .docx ${filterCounts.docx}`]] as const) : []),
              ...(filterCounts.diff > 0 ? ([['diff', `Has diff ${filterCounts.diff}`]] as const) : []),
              ...(filterCounts.active > 0 ? ([['active', `Active ${filterCounts.active}`]] as const) : []),
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              data-testid={`inbox-filter-${id}`}
              onClick={() => setFilter(id)}
              className={`rounded-full px-2.5 py-0.5 transition-colors cursor-pointer ${
                filter === id
                  ? 'bg-[var(--accent-subtle)] text-[var(--ink)] font-medium'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {sky.constellations.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6">
          <div className="flex flex-col items-center gap-2 text-center opacity-75">
            <Sparkles className="h-5 w-5 text-[var(--accent)]" />
            <p className="font-editorial text-[19px] text-[var(--ink-secondary)]">
              {filter === 'all' ? 'Every note starts as a single star.' : 'No stars match this filter.'}
            </p>
          </div>
        </div>
      ) : null}

      {/* Interactive Constellation Hover Popover (click any artifact chip to preview!) */}
      {hovered && hoverCardPos ? (
        <div
          style={{ left: hoverCardPos.left, top: hoverCardPos.top }}
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
          data-testid="inbox-constellation-popover"
          className="orbit-hover-card pointer-events-auto absolute z-30 w-[276px] rounded-[12px] border border-[var(--border)] bg-[var(--bg)]/95 p-3 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <span className="text-[12.5px] font-semibold leading-snug text-[var(--ink)]">{hovered.title}</span>
            <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
              {formatShortAge(hovered.node.updatedMinutesAgo)}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-[var(--accent)]">{breakdownLabel(hovered)}</p>
          {(() => {
            const hHealth = resolveChatHealth(hovered.node);
            return (
              <div
                data-testid="sky-popover-chat-health"
                className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-[var(--border)]/70 pt-2 text-[10px]"
              >
                {hHealth.memoryPct !== null && (
                  <div className="flex items-center gap-1.5">
                    <span className="shrink-0 text-[var(--muted)]">Mem</span>
                    <CellBar lit={litCells(hHealth.memoryPct)} tone={memoryTone(hHealth.memoryPct)} />
                    <span className="shrink-0 font-mono tabular-nums text-[var(--ink-secondary)]">
                      {hHealth.memoryPct}%
                    </span>
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <span className="shrink-0 text-[var(--muted)]">Track</span>
                  <CellBar lit={litCells(hHealth.onTrackPct)} tone={onTrackTone(hHealth.onTrackPct)} />
                  <span className="shrink-0 font-mono tabular-nums text-[var(--ink-secondary)]">
                    {hHealth.onTrackPct}%
                  </span>
                </div>
              </div>
            );
          })()}
          {hovered.artifacts.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1 border-t border-[var(--border)] pt-2">
              {hovered.artifacts.slice(0, 6).map((a) => {
                const isDoc = a.kind === 'file' || a.kind === 'diff';
                if (isDoc && onPreviewArtifact) {
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPreviewArtifact(resolveArtifactPath(hovered, a.label), hovered.node.id, hovered.node.diff);
                      }}
                      className="inline-flex max-w-[126px] items-center gap-1 truncate rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] cursor-pointer transition-colors"
                      title={`Preview ${a.label}`}
                    >
                      <Eye size={10} className="shrink-0 opacity-75" />
                      <span className="truncate">{a.label}</span>
                    </button>
                  );
                }
                return (
                  <span
                    key={a.id}
                    className="max-w-[116px] truncate rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-secondary)]"
                  >
                    {a.label}
                  </span>
                );
              })}
              {hovered.artifacts.length > 6 ? (
                <span className="px-1 py-0.5 text-[10px] text-[var(--muted)]">+{hovered.artifacts.length - 6}</span>
              ) : null}
            </div>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border)]/70 pt-2">
            <div className="flex items-center gap-1">
              {onReadChat && (
                <button
                  type="button"
                  data-testid="sky-popover-read-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onReadChat(hovered.node);
                  }}
                  className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--accent)] cursor-pointer"
                >
                  <BookOpen size={10} />
                  <span>Read</span>
                </button>
              )}
              {onFreshChat && !hovered.pastKey && (
                <button
                  type="button"
                  data-testid="sky-popover-fresh-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFocusedId(null);
                    onFreshChat(hovered.node);
                  }}
                  className="rounded-[5px] border border-[var(--accent)]/35 bg-[var(--accent-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                >
                  Fresh chat →
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setFocusedId(null);
                onOpenChat(hovered.node.id, hovered.pastKey);
              }}
              className="rounded-[5px] bg-[var(--accent)]/15 px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/25 cursor-pointer"
            >
              Open chat
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
