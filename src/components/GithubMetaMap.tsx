import { useMemo, useState } from 'react';
import type { WorkNode } from '../engine/workGraph';

export interface MetaRepoItem {
  repoId: string;
  displayName: string;
  nodes: readonly WorkNode[];
  activeCount: number;
  needsYou: boolean;
  pinned: boolean;
  agents: string[];
}

interface MetaEdge {
  from: string;
  to: string;
  reason: string;
  kind: 'ref' | 'topic';
}

const TOPIC_STOP = new Set([
  'the', 'and', 'for', 'app', 'wip', 'new', 'v1', 'v2', 'tool', 'multi', 'step', 'ai', 'io', 'github', '2026', 'omdp',
]);

function tokensOf(name: string): Set<string> {
  return new Set(
    name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !TOPIC_STOP.has(t))
  );
}

function buildMetaEdges(repos: readonly MetaRepoItem[]): MetaEdge[] {
  const edges: MetaEdge[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string, reason: string, kind: 'ref' | 'topic') => {
    const key = [from, to].sort().join('<>');
    if (from === to || seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to, reason, kind });
  };

  // 1. Direct cross-repo mentions inside node titles/summaries/files.
  for (const src of repos) {
    const blob = src.nodes
      .map((n) => `${n.title} ${n.summary ?? ''} ${(n.files ?? []).join(' ')}`)
      .join(' ')
      .toLowerCase();
    if (!blob) continue;
    for (const dst of repos) {
      if (dst.repoId === src.repoId || dst.repoId.length < 5) continue;
      if (blob.includes(dst.repoId.toLowerCase())) {
        add(src.repoId, dst.repoId, 'refs', 'ref');
      }
    }
  }

  // 2. Shared meaningful domain tokens between project names (e.g. agent, harness, cat).
  const tokMap = new Map(repos.map((r) => [r.repoId, tokensOf(r.repoId)]));
  for (let i = 0; i < repos.length; i += 1) {
    for (let j = i + 1; j < repos.length; j += 1) {
      const a = repos[i];
      const b = repos[j];
      const ta = tokMap.get(a.repoId)!;
      const tb = tokMap.get(b.repoId)!;
      const shared = [...ta].filter((t) => tb.has(t));
      if (shared.length > 0) {
        add(a.repoId, b.repoId, shared[0], 'topic');
      }
    }
  }
  return edges;
}

interface GithubMetaMapProps {
  title: string;
  repos: readonly MetaRepoItem[];
  onOpenRepo: (repoId: string) => void;
  onContextMenuRepo: (e: React.MouseEvent, repo: MetaRepoItem) => void;
}

const CARD_W = 220;
const CARD_H = 74;

/**
 * Recursive workspace map for the `Github` umbrella plate:
 * active projects form a connected constellation above, quiet/empty plates sit neatly on a bottom shelf.
 */
export function GithubMetaMap({
  title,
  repos,
  onOpenRepo,
  onContextMenuRepo,
}: GithubMetaMapProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const active = useMemo(
    () =>
      repos
        .filter((r) => r.activeCount > 0 || r.pinned)
        .slice()
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.activeCount - a.activeCount),
    [repos]
  );
  const quiet = useMemo(
    () => repos.filter((r) => r.activeCount === 0 && !r.pinned),
    [repos]
  );
  const edges = useMemo(() => buildMetaEdges(repos), [repos]);

  // Clean fixed coordinate layout for the active constellation so curved edges connect precisely.
  const activeLayout = useMemo(() => {
    const n = active.length;
    const cols = n <= 2 ? n || 1 : n <= 4 ? 2 : 3;
    const gapX = 56;
    const gapY = 44;
    const rows = Math.ceil(n / cols);
    const width = cols * CARD_W + (cols - 1) * gapX;
    const height = Math.max(CARD_H, rows * CARD_H + (rows - 1) * gapY);
    const pos = new Map<string, { x: number; y: number; cx: number; cy: number }>();
    active.forEach((r, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = col * (CARD_W + gapX);
      const y = row * (CARD_H + gapY);
      pos.set(r.repoId, { x, y, cx: x + CARD_W / 2, cy: y + CARD_H / 2 });
    });
    return { width, height, pos };
  }, [active]);

  const activeEdges = useMemo(
    () => edges.filter((e) => activeLayout.pos.has(e.from) && activeLayout.pos.has(e.to)),
    [edges, activeLayout]
  );

  const connectedToHovered = useMemo(() => {
    const s = new Set<string>();
    if (!hoveredId) return s;
    s.add(hoveredId);
    for (const e of edges) {
      if (e.from === hoveredId) s.add(e.to);
      if (e.to === hoveredId) s.add(e.from);
    }
    return s;
  }, [hoveredId, edges]);

  const linkCountById = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of edges) {
      m.set(e.from, (m.get(e.from) ?? 0) + 1);
      m.set(e.to, (m.get(e.to) ?? 0) + 1);
    }
    return m;
  }, [edges]);

  return (
    <div
      data-testid="github-meta-plate"
      className="absolute inset-0 z-20 overflow-auto bg-[var(--bg)] bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:22px_22px] px-6 py-8"
    >
      <div className="mx-auto flex w-full max-w-[960px] flex-col gap-8">
        {/* Header */}
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h1 className="font-editorial text-[24px] font-normal text-[var(--ink)]">{title}</h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
              {active.length} active · {quiet.length} quiet · {edges.length} connections · hover a plate to trace links
            </p>
          </div>
        </div>

        {/* Active Project Constellation */}
        {active.length > 0 && (
          <div className="flex justify-center overflow-x-auto pb-2">
            <div
              className="relative shrink-0"
              style={{ width: activeLayout.width, height: activeLayout.height }}
            >
              <svg
                width={activeLayout.width}
                height={activeLayout.height}
                className="pointer-events-none absolute inset-0 overflow-visible"
              >
                {activeEdges.map((e) => {
                  const a = activeLayout.pos.get(e.from)!;
                  const b = activeLayout.pos.get(e.to)!;
                  const mx = (a.cx + b.cx) / 2;
                  const my = (a.cy + b.cy) / 2 - (a.cy === b.cy ? 24 : 0);
                  const hi = !hoveredId || e.from === hoveredId || e.to === hoveredId;
                  return (
                    <g key={`${e.from}-${e.to}`} opacity={hi ? 1 : 0.12} className="transition-opacity">
                      <path
                        d={`M ${a.cx} ${a.cy} Q ${mx} ${my} ${b.cx} ${b.cy}`}
                        fill="none"
                        stroke={e.kind === 'ref' ? 'var(--accent)' : 'var(--ink-secondary)'}
                        strokeWidth={e.kind === 'ref' ? 1.8 : 1.1}
                        strokeDasharray={e.kind === 'ref' ? undefined : '4 4'}
                        opacity={e.kind === 'ref' ? 0.75 : 0.4}
                      />
                      {hoveredId && hi && (
                        <g transform={`translate(${mx}, ${my})`}>
                          <rect
                            x={-(e.reason.length * 3.5 + 8)}
                            y={-9}
                            width={e.reason.length * 7 + 16}
                            height={18}
                            rx={9}
                            fill="var(--bg)"
                            stroke={e.kind === 'ref' ? 'var(--accent)' : 'var(--border)'}
                            strokeWidth={1}
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={9.5}
                            fill={e.kind === 'ref' ? 'var(--accent)' : 'var(--muted)'}
                            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                          >
                            {e.reason}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>

              {active.map((repo) => {
                const p = activeLayout.pos.get(repo.repoId)!;
                const dimmed = hoveredId !== null && !connectedToHovered.has(repo.repoId);
                const links = linkCountById.get(repo.repoId) ?? 0;
                return (
                  <button
                    key={repo.repoId}
                    type="button"
                    onMouseEnter={() => setHoveredId(repo.repoId)}
                    onMouseLeave={() => setHoveredId((cur) => (cur === repo.repoId ? null : cur))}
                    onClick={() => onOpenRepo(repo.repoId)}
                    onContextMenu={(e) => onContextMenuRepo(e, repo)}
                    style={{ left: p.x, top: p.y, width: CARD_W, height: CARD_H }}
                    className={`absolute flex flex-col justify-between rounded-[11px] border bg-[var(--bg)] px-3.5 py-2.5 text-left shadow-sm transition-all cursor-pointer ${
                      hoveredId === repo.repoId
                        ? 'border-[var(--ink)] shadow-md'
                        : repo.needsYou
                          ? 'border-[var(--accent)]/60'
                          : 'border-[var(--border)] hover:border-[var(--ink-secondary)]'
                    } ${dimmed ? 'opacity-30' : 'opacity-100'}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-[12.5px] font-semibold text-[var(--ink)]">
                        {repo.displayName}
                      </span>
                      {repo.needsYou && (
                        <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" title="Needs you" />
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-[var(--muted)]">
                      <span>{repo.activeCount} step{repo.activeCount === 1 ? '' : 's'}</span>
                      <span>
                        {links > 0 ? `${links} link${links === 1 ? '' : 's'}` : repo.agents.slice(0, 1).join('')}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Quiet / empty plates shelf (recursive symmetry with quiet areas inside a repo) */}
        {quiet.length > 0 && (
          <div className="border-t border-[var(--border)]/70 pt-5">
            <div className="mb-2.5 text-[11px] font-medium uppercase tracking-wider text-[var(--muted)]">
              Quiet plates
            </div>
            <div className="flex flex-wrap gap-2">
              {quiet.map((repo) => {
                const dimmed = hoveredId !== null && !connectedToHovered.has(repo.repoId);
                const links = linkCountById.get(repo.repoId) ?? 0;
                return (
                  <button
                    key={repo.repoId}
                    type="button"
                    onMouseEnter={() => setHoveredId(repo.repoId)}
                    onMouseLeave={() => setHoveredId((cur) => (cur === repo.repoId ? null : cur))}
                    onClick={() => onOpenRepo(repo.repoId)}
                    onContextMenu={(e) => onContextMenuRepo(e, repo)}
                    className={`flex items-center gap-2 rounded-[8px] border border-[var(--border)] bg-[var(--bg)]/85 px-3 py-1.5 text-[12.5px] text-[var(--ink-secondary)] transition-all hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer ${
                      dimmed ? 'opacity-30' : 'opacity-100'
                    }`}
                  >
                    <span>{repo.displayName}</span>
                    {links > 0 && (
                      <span className="font-mono text-[11px] text-[var(--muted)]">{links}↗</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
