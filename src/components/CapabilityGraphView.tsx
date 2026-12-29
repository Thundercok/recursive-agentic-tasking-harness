import { memo, useMemo, useState } from 'react';
import {
  computeCapabilityLayout,
  type CapabilityEdge,
  type CapabilityNode,
} from '../engine/capabilityGraph';

interface CapabilityGraphViewProps {
  nodes: readonly CapabilityNode[];
  edges: readonly CapabilityEdge[];
  selectedNodeId?: string | null;
  onSelectNode: (nodeId: string) => void;
}

function chipStatusColor(node: CapabilityNode): string | null {
  if (node.chats.some((c) => c.status === 'failed')) return 'var(--danger)';
  if (node.chats.some((c) => c.status === 'needs_you')) return 'var(--accent)';
  return null;
}

export const CapabilityGraphView = memo(function CapabilityGraphView({
  nodes,
  edges,
  selectedNodeId = null,
  onSelectNode,
}: CapabilityGraphViewProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const layout = useMemo(
    () => computeCapabilityLayout(nodes, edges),
    [nodes, edges]
  );

  const activeId = hoveredId ?? selectedNodeId;
  const connectedNodes = activeId ? layout.connectedByNodeId[activeId] ?? null : null;
  const connectedEdges = activeId ? layout.edgeIdsByNodeId[activeId] ?? null : null;

  if (layout.nodes.length === 0) {
    return (
      <div className="rounded-[10px] border border-dashed border-[var(--border)] bg-[var(--bg-subtle)]/40 px-4 py-8 text-center text-[12.5px] text-[var(--muted)]">
        No capability domains discovered yet for this repository.
      </div>
    );
  }

  return (
    <div
      data-testid="capability-graph-view"
      className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-subtle)]/45 overflow-hidden"
    >
      {/* Compact Top Meta Strip */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)]/80 bg-[var(--bg)]/80 px-3.5 py-2 font-mono text-[10.5px] text-[var(--muted)]">
        <span>
          {layout.nodes.length} domains · {layout.edges.length} AST import links
        </span>
        <span className="hidden sm:inline">Hover to trace · Click to inspect</span>
      </div>

      {/* Tight-Bounded Scrollable Graph Stage (no giant SVG raster layer, no blur) */}
      <div
        className="overflow-x-auto overflow-y-auto max-h-[540px] px-2 py-2.5"
        onMouseLeave={() => setHoveredId(null)}
      >
        <div
          className="relative mx-auto select-none"
          style={{ width: layout.width, height: layout.height }}
        >
          {/* Tight Exact-Size Edge SVG Layer */}
          <svg
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="pointer-events-none absolute top-0 left-0 overflow-visible"
            aria-hidden="true"
          >
            <defs>
              <marker
                id="cap-arrow-muted"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 7 4 L 1 6.5 z" fill="var(--muted)" fillOpacity="0.6" />
              </marker>
              <marker
                id="cap-arrow-out"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 7 4 L 1 6.5 z" fill="var(--accent)" />
              </marker>
              <marker
                id="cap-arrow-in"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 7 4 L 1 6.5 z" fill="var(--ink-secondary)" />
              </marker>
            </defs>

            {layout.edges.map((edge) => {
              const isConnected = connectedEdges ? connectedEdges.has(edge.id) : false;
              const isOutgoing = activeId !== null && edge.from === activeId;
              const isDimmed = activeId !== null && !isConnected;

              const stroke = isConnected
                ? isOutgoing
                  ? 'var(--accent)'
                  : 'var(--ink-secondary)'
                : 'var(--muted)';
              const strokeOpacity = isConnected ? 0.92 : isDimmed ? 0.14 : 0.42;
              const markerEnd = isConnected
                ? isOutgoing
                  ? 'url(#cap-arrow-out)'
                  : 'url(#cap-arrow-in)'
                : 'url(#cap-arrow-muted)';

              return (
                <g key={edge.id}>
                  <path
                    data-testid={edge.id}
                    d={edge.path}
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={strokeOpacity}
                    strokeWidth={isConnected ? Math.max(edge.strokeWidth, 1.85) : edge.strokeWidth}
                    strokeDasharray={edge.isBackEdge ? '4 3' : undefined}
                    strokeLinecap="round"
                    markerEnd={markerEnd}
                  />
                  {isConnected && (
                    <g
                      data-testid={`cap-weight-${edge.from}-${edge.to}`}
                      transform={`translate(${edge.midX}, ${edge.midY})`}
                    >
                      <rect
                        x={-13}
                        y={-9}
                        width={26}
                        height={18}
                        rx={9}
                        fill="var(--bg)"
                        stroke={isOutgoing ? 'var(--accent)' : 'var(--ink-secondary)'}
                        strokeWidth={1}
                      />
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={isOutgoing ? 'var(--accent)' : 'var(--ink)'}
                        fontSize={10}
                        fontWeight="600"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      >
                        {edge.weight}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Crisp Hardware-Accelerated HTML Node Chips */}
          {layout.nodes.map(({ node, x, y, width, height }) => {
            const isActive = activeId === node.id;
            const isDimmed = connectedNodes !== null && !connectedNodes.has(node.id);
            const dot = chipStatusColor(node);
            const chatCount = node.chats.length;

            return (
              <button
                key={node.id}
                type="button"
                data-testid={`cap-node-${node.id}`}
                aria-label={`${node.label}, ${node.fileCount} files${chatCount > 0 ? `, ${chatCount} tied chats` : ''}`}
                onMouseEnter={() => setHoveredId(node.id)}
                onFocus={() => setHoveredId(node.id)}
                onBlur={() => setHoveredId((cur) => (cur === node.id ? null : cur))}
                onClick={() => onSelectNode(node.id)}
                style={{
                  width,
                  height,
                  transform: `translate3d(${x}px, ${y}px, 0)`,
                }}
                className={`absolute top-0 left-0 flex flex-col justify-center rounded-[9px] border px-3 py-2 text-left transition-opacity duration-150 cursor-pointer ${
                  isActive
                    ? 'border-[var(--ink)] bg-[var(--bg)] shadow-[0_2px_8px_rgba(20,20,19,0.08)]'
                    : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--ink-secondary)]'
                } ${isDimmed ? 'opacity-35' : 'opacity-100'}`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {dot && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: dot }}
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate text-[12.5px] font-medium leading-tight text-[var(--ink)]">
                    {node.label}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                  <span>
                    {node.fileCount} {node.fileCount === 1 ? 'file' : 'files'}
                  </span>
                  {chatCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[var(--ink-secondary)]">
                        {chatCount} {chatCount === 1 ? 'chat' : 'chats'}
                      </span>
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Quiet Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)]/70 bg-[var(--bg)]/60 px-3.5 py-1.5 font-mono text-[10px] text-[var(--muted)]">
        <span>Top → bottom: imports</span>
        <span className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
            imports
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--ink-secondary)]" aria-hidden="true" />
            used by
          </span>
        </span>
      </div>
    </div>
  );
});
