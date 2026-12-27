import { useMemo, useState } from 'react';
import {
  CHAT_EDGE_LABELS,
  CHAT_ROLE_LABELS,
  formatMinutesAgoShort,
  getRepoTone,
  selectCleanDisplayEdges,
  type ChatEdgeKind,
  type ChatEdgeVisibility,
  type ChatRelationEdge,
  type DriftLineageResult,
} from '../engine/chatRelationGraph';

export interface DriftLineageTimelineProps {
  lineage: DriftLineageResult;
  edges: readonly ChatRelationEdge[];
  edgeVisibility: ChatEdgeVisibility;
  showAllCrossLinks: boolean;
  selectedChatId: string | null;
  onSelectChat: (chatId: string) => void;
}

const EDGE_COLOR: Record<ChatEdgeKind, string> = {
  serves: 'var(--border)',
  returns_to: 'var(--accent)',
  continues: '#4A6FA5',
  supersedes: 'var(--muted)',
  competes_with: '#7A5C88',
  spun_off_from: '#5A7D62',
  file_handoff_24h: 'var(--warning)',
};

export function DriftLineageTimeline({
  lineage,
  edges,
  edgeVisibility,
  showAllCrossLinks,
  selectedChatId,
  onSelectChat,
}: DriftLineageTimelineProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const focusedId = hoveredId ?? selectedChatId;

  const pointById = useMemo(
    () => new Map(lineage.points.map((p) => [p.node.id, p])),
    [lineage.points]
  );

  const visibleEdges = useMemo(() => {
    const eligible = edges.filter(
      (e) =>
        edgeVisibility[e.kind] &&
        pointById.has(e.fromId) &&
        pointById.has(e.toId)
    );
    return selectCleanDisplayEdges(eligible, focusedId, showAllCrossLinks);
  }, [edges, edgeVisibility, pointById, focusedId, showAllCrossLinks]);

  const timeTicks = useMemo(() => {
    const max = lineage.maxMinutesAgo;
    const steps = 4;
    return Array.from({ length: steps + 1 }, (_, i) => {
      const frac = i / steps;
      const minsAgo = Math.round(max * (1 - frac));
      const x = Math.round(112 + frac * (lineage.width - 112 - 230));
      return {
        x,
        label:
          minsAgo === 0
            ? 'Now'
            : `-${formatMinutesAgoShort(minsAgo).replace(' ago', '')}`,
      };
    });
  }, [lineage.maxMinutesAgo, lineage.width]);

  if (lineage.points.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-[var(--muted)]">
        No chats match the current filter.
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-auto bg-[var(--bg)] px-6 py-5">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs text-[var(--muted)]">
          Time moves left to right. Lower position means stronger drift away from Chat 0&apos;s top spine.
        </p>
        <div className="flex items-center gap-3 text-[11px] font-mono text-[var(--muted)]">
          <span className="text-[var(--accent)]">─ Fold-back</span>
          <span className="text-[#4A6FA5]">-- Handoff</span>
          <span className="text-[#5A7D62]">·· Spun off</span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <div
          className="relative"
          style={{ width: lineage.width, height: lineage.height }}
        >
          {/* Quiet time grid */}
          {timeTicks.map((tick) => (
            <div
              key={tick.label}
              className="pointer-events-none absolute top-0 bottom-0 border-l border-[var(--border)]/60"
              style={{ left: tick.x }}
            >
              <span className="ml-1.5 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                {tick.label}
              </span>
            </div>
          ))}

          {/* Cluster Drift Bands */}
          {lineage.clusters.map((cluster) => {
            const spinoffY = cluster.topY + 42 + Math.round(0.65 * 220);
            return (
              <div
                key={cluster.anchorId}
                className="pointer-events-none absolute left-0 right-0 border-t border-[var(--border)]"
                style={{ top: cluster.topY, height: cluster.height }}
              >
                <div className="flex items-baseline gap-2 pt-2 text-xs">
                  <span className="font-editorial text-sm font-medium text-[var(--ink)]">
                    {cluster.title}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--muted)]">
                    {cluster.repoId}
                  </span>
                </div>

                <div
                  className="absolute left-0 font-mono text-[10px] tabular-nums text-[var(--muted)]"
                  style={{ top: 38 }}
                >
                  0% spine
                </div>
                <div
                  className="absolute left-0 font-mono text-[10px] tabular-nums text-[var(--accent)]"
                  style={{ top: spinoffY - cluster.topY - 7 }}
                >
                  65% spin-off
                </div>

                {/* Top spine reference line */}
                <div
                  className="absolute left-24 right-4 border-t border-[var(--border)]/70"
                  style={{ top: 44 }}
                />
                {/* Spin-off threshold reference line */}
                <div
                  className="absolute left-24 right-4 border-t border-dashed border-[var(--accent)]/35"
                  style={{ top: spinoffY - cluster.topY }}
                />
              </div>
            );
          })}

          {/* Trajectory Curves */}
          <svg
            width={lineage.width}
            height={lineage.height}
            className="pointer-events-none absolute inset-0"
          >
            {visibleEdges.map((edge) => {
              const from = pointById.get(edge.fromId);
              const to = pointById.get(edge.toId);
              if (!from || !to) return null;

              const midX = (from.x + to.x) / 2;
              const d = `M ${from.x} ${from.y} C ${midX} ${from.y}, ${midX} ${to.y}, ${to.x} ${to.y}`;
              const touchesFocus =
                focusedId !== null &&
                (edge.fromId === focusedId || edge.toId === focusedId);
              const isDimmed = focusedId !== null && !touchesFocus;

              return (
                <g key={edge.id} opacity={isDimmed ? 0.16 : 0.88}>
                  <path
                    d={d}
                    fill="none"
                    stroke={
                      touchesFocus && edge.kind === 'serves'
                        ? 'var(--ink-secondary)'
                        : EDGE_COLOR[edge.kind]
                    }
                    strokeWidth={edge.kind === 'returns_to' ? 2 : 1.4}
                    strokeDasharray={
                      !edge.confirmed ||
                      edge.kind === 'continues' ||
                      edge.kind === 'file_handoff_24h'
                        ? '5 4'
                        : edge.kind === 'spun_off_from' || edge.kind === 'supersedes'
                          ? '2 4'
                          : undefined
                    }
                  />
                  {touchesFocus && (
                    <text
                      x={midX}
                      y={(from.y + to.y) / 2 - 5}
                      textAnchor="middle"
                      fontSize="10"
                      fill={
                        edge.kind === 'returns_to'
                          ? 'var(--accent)'
                          : 'var(--ink-secondary)'
                      }
                      className="font-mono"
                    >
                      {CHAT_EDGE_LABELS[edge.kind]}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Collision-Free Timeline Cards */}
          {lineage.points.map((pt) => {
            const { node } = pt;
            const isSelected = selectedChatId === node.id;
            const isAnchor = node.role === 'anchor';
            const isMargin = node.driftBand === 'margin' || node.quarantined;
            const tone = getRepoTone(node.repoId);

            return (
              <button
                key={node.id}
                type="button"
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId((c) => (c === node.id ? null : c))}
                onClick={() => onSelectChat(node.id)}
                style={{
                  left: pt.x - 6,
                  top: pt.y - 12,
                  opacity: isMargin && !isSelected ? 0.62 : 1,
                }}
                className="group absolute flex items-center gap-2 text-left"
              >
                <span
                  className={`h-3 w-3 shrink-0 rounded-full border-2 ${
                    isSelected ? 'scale-125' : ''
                  }`}
                  style={{
                    borderColor: isSelected
                      ? 'var(--accent)'
                      : isAnchor
                        ? 'var(--ink)'
                        : tone.border,
                    backgroundColor: isAnchor ? 'var(--ink)' : 'var(--bg)',
                  }}
                />
                <span
                  className={`block w-[198px] rounded-md border px-2.5 py-1.5 transition-colors ${
                    isSelected
                      ? 'border-[var(--ink)] bg-[var(--bg)] shadow-xs'
                      : 'border-[var(--border)] bg-[var(--bg)]/95 group-hover:border-[var(--ink-secondary)]'
                  }`}
                >
                  <span className="block truncate text-[12px] font-medium text-[var(--ink)]">
                    {node.title}
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                    <span className="truncate">{CHAT_ROLE_LABELS[node.role]}</span>
                    {!isAnchor && (
                      <span
                        className={
                          node.driftScore >= 65 ? 'text-[var(--accent)] font-medium' : ''
                        }
                      >
                        {node.driftScore}%
                      </span>
                    )}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
