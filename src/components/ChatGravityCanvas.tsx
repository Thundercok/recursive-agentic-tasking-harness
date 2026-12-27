import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CHAT_EDGE_LABELS,
  CHAT_ROLE_LABELS,
  formatMinutesAgoShort,
  getRepoTone,
  selectCleanDisplayEdges,
  type ChatEdgeKind,
  type ChatEdgeVisibility,
  type ChatLayoutResult,
  type ChatNode,
  type ChatRelationEdge,
} from '../engine/chatRelationGraph';

export interface ChatGravityCanvasProps {
  layout: ChatLayoutResult;
  edges: readonly ChatRelationEdge[];
  edgeVisibility: ChatEdgeVisibility;
  showAllCrossLinks: boolean;
  selectedChatId: string | null;
  selectedChatIds: ReadonlySet<string>;
  collapsedAnchorIds: ReadonlySet<string>;
  onSelectChat: (chatId: string, additive?: boolean) => void;
  onSelectMultiple: (chatIds: string[]) => void;
  onClearSelection: () => void;
  onMoveChat: (chatId: string, dx: number, dy: number) => void;
  onCreateEdge: (fromId: string, toId: string, kind: ChatEdgeKind) => void;
  onReparentChat: (chatId: string, newParentId: string) => void;
  onToggleCollapseAnchor: (anchorId: string) => void;
  onAcceptSoftEdge: (edge: ChatRelationEdge) => void;
  onDismissSoftEdge: (edge: ChatRelationEdge) => void;
  onOpenChat: (chat: ChatNode) => void;
}

interface ViewportState {
  scale: number;
  tx: number;
  ty: number;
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

function computeCleanBezier(
  from: { x: number; y: number; width: number; height: number },
  to: { x: number; y: number; width: number; height: number },
  kind: ChatEdgeKind
): { d: string; midX: number; midY: number } {
  const fromCy = from.y + from.height / 2;
  const toCy = to.y + to.height / 2;

  let sx = from.x + from.width;
  let sy = fromCy;
  let ex = to.x;
  let ey = toCy;

  if (from.x > to.x + to.width * 0.4) {
    sx = from.x;
    ex = to.x + to.width;
  } else if (Math.abs(from.x - to.x) < 40) {
    // Same column: curve gently along the left gutter so it never cuts across cards
    sx = from.x;
    ex = to.x;
    const bow = Math.min(54, Math.max(30, Math.abs(toCy - fromCy) * 0.28));
    const d = `M ${sx} ${sy} C ${sx - bow} ${sy}, ${ex - bow} ${ey}, ${ex} ${ey}`;
    return { d, midX: sx - bow * 0.8, midY: (sy + ey) / 2 };
  }

  const dx = Math.abs(ex - sx);
  const ctrl = Math.max(36, Math.min(130, dx * 0.46));
  const c1x = sx <= ex ? sx + ctrl : sx - ctrl;
  const c2x = sx <= ex ? ex - ctrl : ex + ctrl;
  const lift = kind === 'file_handoff_24h' ? 20 : 0;
  const d = `M ${sx} ${sy} C ${c1x} ${sy + lift}, ${c2x} ${ey + lift}, ${ex} ${ey}`;
  return { d, midX: (sx + ex) / 2, midY: (sy + ey) / 2 + lift * 0.55 };
}

export function ChatGravityCanvas({
  layout,
  edges,
  edgeVisibility,
  showAllCrossLinks,
  selectedChatId,
  selectedChatIds,
  collapsedAnchorIds,
  onSelectChat,
  onSelectMultiple,
  onClearSelection,
  onMoveChat,
  onCreateEdge,
  onReparentChat,
  onToggleCollapseAnchor,
  onAcceptSoftEdge,
  onDismissSoftEdge,
  onOpenChat,
}: ChatGravityCanvasProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<ViewportState>({
    scale: 1,
    tx: 24,
    ty: 16,
  });
  const [hoveredChatId, setHoveredChatId] = useState<string | null>(null);
  const [draggingNode, setDraggingNode] = useState<{
    id: string;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
    reparentMode: boolean;
  } | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [wiringFrom, setWiringFrom] = useState<{
    fromId: string;
    sx: number;
    sy: number;
    cx: number;
    cy: number;
  } | null>(null);
  const [pendingWire, setPendingWire] = useState<{
    fromId: string;
    toId: string;
    x: number;
    y: number;
  } | null>(null);
  const [marquee, setMarquee] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [panning, setPanning] = useState<{
    startX: number;
    startY: number;
    origTx: number;
    origTy: number;
  } | null>(null);

  const focusedId = hoveredChatId ?? selectedChatId;

  const posMap = useMemo(
    () => new Map(layout.nodes.map((p) => [p.node.id, p])),
    [layout.nodes]
  );

  // Per-chat quick status indicators derived from edges (without drawing extra spaghetti)
  const chatEdgeMeta = useMemo(() => {
    const folded = new Set<string>();
    const contactFileByChat = new Map<string, string>();
    for (const e of edges) {
      if (e.kind === 'returns_to' && e.confirmed) folded.add(e.fromId);
      if (e.kind === 'file_handoff_24h' && e.sharedFiles?.[0]) {
        if (!contactFileByChat.has(e.toId)) {
          contactFileByChat.set(e.toId, e.sharedFiles[0].split('/').pop() ?? e.sharedFiles[0]);
        }
      }
    }
    return { folded, contactFileByChat };
  }, [edges]);

  const cleanEdges = useMemo(() => {
    const eligible = edges.filter(
      (e) =>
        edgeVisibility[e.kind] && posMap.has(e.fromId) && posMap.has(e.toId)
    );
    return selectCleanDisplayEdges(eligible, focusedId, showAllCrossLinks);
  }, [edges, edgeVisibility, posMap, focusedId, showAllCrossLinks]);

  const fitView = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pad = 28;
    const scaleX = (rect.width - pad * 2) / Math.max(1, layout.bounds.width);
    const scaleY = (rect.height - pad * 2) / Math.max(1, layout.bounds.height);
    // Keep text comfortably readable — never crush below 0.72 unless viewport is tiny
    const scale = Math.max(0.62, Math.min(1.0, Math.min(scaleX, scaleY)));
    const tx = Math.round(
      Math.max(16, (rect.width - layout.bounds.width * scale) / 2 - layout.bounds.minX * scale)
    );
    const ty = Math.round(
      Math.max(14, (rect.height - layout.bounds.height * scale) / 2 - layout.bounds.minY * scale)
    );
    setViewport({ scale, tx, ty });
  }, [layout.bounds]);

  useEffect(() => {
    fitView();
  }, [fitView]);

  const toWorld = useCallback(
    (clientX: number, clientY: number) => {
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - viewport.tx) / viewport.scale,
        y: (clientY - rect.top - viewport.ty) / viewport.scale,
      };
    },
    [viewport]
  );

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect) return;
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      setViewport((prev) => {
        const factor = e.deltaY < 0 ? 1.09 : 0.92;
        const nextScale = Math.max(0.48, Math.min(1.4, prev.scale * factor));
        const ratio = nextScale / prev.scale;
        return {
          scale: nextScale,
          tx: px - (px - prev.tx) * ratio,
          ty: py - (py - prev.ty) * ratio,
        };
      });
    } else {
      setViewport((prev) => ({
        ...prev,
        tx: prev.tx - e.deltaX,
        ty: prev.ty - e.deltaY,
      }));
    }
  }, []);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-chat-card="true"]')) return;
    if ((e.target as HTMLElement).closest('[data-canvas-ui="true"]')) return;

    setPendingWire(null);
    if (e.shiftKey) {
      const w = toWorld(e.clientX, e.clientY);
      setMarquee({ x0: w.x, y0: w.y, x1: w.x, y1: w.y });
      return;
    }

    onClearSelection();
    setPanning({
      startX: e.clientX,
      startY: e.clientY,
      origTx: viewport.tx,
      origTy: viewport.ty,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panning) {
      setViewport((prev) => ({
        ...prev,
        tx: panning.origTx + (e.clientX - panning.startX),
        ty: panning.origTy + (e.clientY - panning.startY),
      }));
      return;
    }

    if (marquee) {
      const w = toWorld(e.clientX, e.clientY);
      setMarquee((prev) => (prev ? { ...prev, x1: w.x, y1: w.y } : null));
      return;
    }

    if (wiringFrom) {
      const w = toWorld(e.clientX, e.clientY);
      setWiringFrom((prev) => (prev ? { ...prev, cx: w.x, cy: w.y } : null));
      return;
    }

    if (draggingNode) {
      const dx = (e.clientX - draggingNode.startX) / viewport.scale;
      const dy = (e.clientY - draggingNode.startY) / viewport.scale;
      setDraggingNode((prev) => (prev ? { ...prev, dx, dy } : null));
      if (draggingNode.reparentMode) {
        const w = toWorld(e.clientX, e.clientY);
        const hit = layout.nodes.find(
          (p) =>
            p.node.id !== draggingNode.id &&
            w.x >= p.x &&
            w.x <= p.x + p.width &&
            w.y >= p.y &&
            w.y <= p.y + p.height
        );
        setDropTargetId(hit?.node.id ?? null);
      }
    }
  };

  const handlePointerUp = () => {
    if (panning) {
      setPanning(null);
      return;
    }

    if (marquee) {
      const minX = Math.min(marquee.x0, marquee.x1);
      const maxX = Math.max(marquee.x0, marquee.x1);
      const minY = Math.min(marquee.y0, marquee.y1);
      const maxY = Math.max(marquee.y0, marquee.y1);
      if (maxX - minX > 12 || maxY - minY > 12) {
        const hitIds = layout.nodes
          .filter(
            (p) =>
              p.x + p.width >= minX &&
              p.x <= maxX &&
              p.y + p.height >= minY &&
              p.y <= maxY
          )
          .map((p) => p.node.id);
        onSelectMultiple(hitIds);
      }
      setMarquee(null);
      return;
    }

    if (wiringFrom) {
      const hit = layout.nodes.find(
        (p) =>
          p.node.id !== wiringFrom.fromId &&
          wiringFrom.cx >= p.x - 12 &&
          wiringFrom.cx <= p.x + p.width + 12 &&
          wiringFrom.cy >= p.y - 12 &&
          wiringFrom.cy <= p.y + p.height + 12
      );
      if (hit) {
        setPendingWire({
          fromId: wiringFrom.fromId,
          toId: hit.node.id,
          x: hit.x + hit.width / 2,
          y: hit.y - 12,
        });
      }
      setWiringFrom(null);
      return;
    }

    if (draggingNode) {
      if (draggingNode.reparentMode && dropTargetId) {
        onReparentChat(draggingNode.id, dropTargetId);
      } else if (Math.abs(draggingNode.dx) > 4 || Math.abs(draggingNode.dy) > 4) {
        onMoveChat(draggingNode.id, draggingNode.dx, draggingNode.dy);
      }
      setDraggingNode(null);
      setDropTargetId(null);
    }
  };

  // Deduplicated visible column headers (Anchor, Serving, Diverged, Margin)
  const columnHeaders = useMemo(() => {
    const seen = new Set<number>();
    const cols: Array<{ key: string; label: string; x: number; width: number; muted?: boolean }> = [
      { key: 'anchor', label: 'Chat 0 · Anchor', x: 36, width: 256 },
    ];
    for (const band of layout.driftBands ?? []) {
      if (seen.has(band.x)) continue;
      seen.add(band.x);
      cols.push({
        key: band.id,
        label: band.label,
        x: band.x + 18,
        width: 244,
        muted: band.id === 'margin',
      });
    }
    return cols;
  }, [layout.driftBands]);

  // Subtle highlight set for hovered/selected node's immediate neighborhood
  const neighborIds = useMemo(() => {
    if (!focusedId) return null;
    const set = new Set<string>([focusedId]);
    for (const e of cleanEdges) {
      if (e.fromId === focusedId) set.add(e.toId);
      if (e.toId === focusedId) set.add(e.fromId);
    }
    return set;
  }, [focusedId, cleanEdges]);

  return (
    <div
      ref={viewportRef}
      onWheel={handleWheel}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      className="relative h-full w-full overflow-hidden select-none bg-[var(--bg)]"
      style={{ cursor: panning ? 'grabbing' : 'grab' }}
    >
      {/* Quiet bottom-right zoom control only — zero floating instruction banners */}
      <div
        data-canvas-ui="true"
        className="absolute bottom-4 right-4 z-20 flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg)]/95 px-2 py-1 text-xs text-[var(--muted)]"
      >
        <button
          type="button"
          onClick={() =>
            setViewport((v) => ({ ...v, scale: Math.max(0.48, v.scale - 0.1) }))
          }
          className="rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
          aria-label="Zoom out"
        >
          −
        </button>
        <span className="w-10 text-center font-mono tabular-nums text-[var(--ink-secondary)]">
          {Math.round(viewport.scale * 100)}%
        </span>
        <button
          type="button"
          onClick={() =>
            setViewport((v) => ({ ...v, scale: Math.min(1.4, v.scale + 0.1) }))
          }
          className="rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
          aria-label="Zoom in"
        >
          +
        </button>
        <button
          type="button"
          onClick={fitView}
          className="ml-1 border-l border-[var(--border)] pl-2 pr-1 py-0.5 hover:text-[var(--ink)] whitespace-nowrap shrink-0"
        >
          Fit
        </button>
      </div>

      {/* Transformed Paper Plane */}
      <div
        className="origin-top-left"
        style={{
          transform: `translate3d(${viewport.tx}px, ${viewport.ty}px, 0) scale(${viewport.scale})`,
          width: layout.bounds.width,
          height: layout.bounds.height,
        }}
      >
        {/* Minimal Editorial Column Headings (hairline bottom rule, no heavy vertical boxes) */}
        <div className="pointer-events-none absolute inset-0">
          {columnHeaders.map((col) => (
            <div
              key={col.key}
              style={{ left: col.x, width: col.width, top: 14 }}
              className={`absolute border-b border-[var(--border)] pb-1.5 text-xs ${
                col.muted ? 'text-[var(--muted)]' : 'font-medium text-[var(--ink-secondary)]'
              }`}
            >
              {col.label}
            </div>
          ))}

          {/* Quiet separator between distinct Chat 0 clusters */}
          {layout.clusterBands?.map((cb, idx) =>
            idx > 0 ? (
              <div
                key={cb.anchorId}
                style={{ top: cb.y - 18, left: 24, right: 24 }}
                className="absolute border-t border-[var(--border)]/75"
              />
            ) : null
          )}
        </div>

        {/* Clean SVG Wire Layer */}
        <svg
          width={layout.bounds.width + 160}
          height={layout.bounds.height + 160}
          className="pointer-events-none absolute inset-0 overflow-visible"
        >
          <defs>
            <marker
              id="gm-arrow-muted"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--muted)" />
            </marker>
            <marker
              id="gm-arrow-accent"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--accent)" />
            </marker>
            <marker
              id="gm-arrow-warning"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--warning)" />
            </marker>
          </defs>

          {cleanEdges.map((edge) => {
            const fromPos = posMap.get(edge.fromId);
            const toPos = posMap.get(edge.toId);
            if (!fromPos || !toPos) return null;

            const adjFrom =
              draggingNode && draggingNode.id === edge.fromId && !draggingNode.reparentMode
                ? { ...fromPos, x: fromPos.x + draggingNode.dx, y: fromPos.y + draggingNode.dy }
                : fromPos;
            const adjTo =
              draggingNode && draggingNode.id === edge.toId && !draggingNode.reparentMode
                ? { ...toPos, x: toPos.x + draggingNode.dx, y: toPos.y + draggingNode.dy }
                : toPos;

            const { d, midX, midY } = computeCleanBezier(adjFrom, adjTo, edge.kind);
            const touchesFocus =
              focusedId !== null &&
              (edge.fromId === focusedId || edge.toId === focusedId);
            const isDimmed = focusedId !== null && !touchesFocus;

            const stroke =
              touchesFocus && edge.kind === 'serves'
                ? 'var(--ink-secondary)'
                : EDGE_COLOR[edge.kind];

            const markerEnd =
              edge.kind === 'returns_to'
                ? 'url(#gm-arrow-accent)'
                : edge.kind === 'file_handoff_24h'
                  ? 'url(#gm-arrow-warning)'
                  : touchesFocus
                    ? 'url(#gm-arrow-muted)'
                    : undefined;

            const dash = !edge.confirmed
              ? '4 4'
              : edge.kind === 'continues' || edge.kind === 'file_handoff_24h'
                ? '5 4'
                : edge.kind === 'spun_off_from' || edge.kind === 'supersedes'
                  ? '2 4'
                  : undefined;

            return (
              <g key={edge.id} opacity={isDimmed ? 0.18 : edge.confirmed ? 0.92 : 0.65}>
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={edge.kind === 'returns_to' ? 2 : touchesFocus ? 1.75 : 1.35}
                  strokeDasharray={dash}
                  markerEnd={markerEnd}
                />
                {/* Show crisp edge label ONLY when focused/hovered so idle map has ZERO floating text collisions */}
                {touchesFocus && (
                  <g>
                    <rect
                      x={midX - 44}
                      y={midY - 15}
                      width={88}
                      height={17}
                      rx={3}
                      fill="var(--bg)"
                    />
                    <text
                      x={midX}
                      y={midY - 3}
                      textAnchor="middle"
                      fontSize="10.5"
                      fill={
                        edge.kind === 'returns_to'
                          ? 'var(--accent)'
                          : edge.kind === 'file_handoff_24h'
                            ? 'var(--warning)'
                            : 'var(--ink-secondary)'
                      }
                      className="font-mono"
                    >
                      {CHAT_EDGE_LABELS[edge.kind]}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {wiringFrom && (
            <path
              d={`M ${wiringFrom.sx} ${wiringFrom.sy} L ${wiringFrom.cx} ${wiringFrom.cy}`}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={1.8}
              strokeDasharray="5 4"
            />
          )}

          {marquee && (
            <rect
              x={Math.min(marquee.x0, marquee.x1)}
              y={Math.min(marquee.y0, marquee.y1)}
              width={Math.abs(marquee.x1 - marquee.x0)}
              height={Math.abs(marquee.y1 - marquee.y0)}
              fill="var(--accent-subtle)"
              stroke="var(--accent)"
              strokeWidth={1.2}
              strokeDasharray="4 3"
            />
          )}
        </svg>

        {/* Soft-wire confirm button ONLY on currently focused chat's ghost wire */}
        {cleanEdges
          .filter(
            (e) =>
              !e.confirmed &&
              focusedId !== null &&
              (e.fromId === focusedId || e.toId === focusedId)
          )
          .map((edge) => {
            const fromPos = posMap.get(edge.fromId);
            const toPos = posMap.get(edge.toId);
            if (!fromPos || !toPos) return null;
            const { midX, midY } = computeCleanBezier(fromPos, toPos, edge.kind);
            return (
              <div
                key={`soft-${edge.id}`}
                data-canvas-ui="true"
                style={{ left: midX - 58, top: midY + 6 }}
                className="absolute z-20 flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11px] shadow-xs"
              >
                <button
                  type="button"
                  onClick={() => onAcceptSoftEdge(edge)}
                  className="font-medium text-[var(--accent)] hover:underline whitespace-nowrap shrink-0"
                >
                  Confirm
                </button>
                <span className="text-[var(--muted)]" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => onDismissSoftEdge(edge)}
                  className="text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                >
                  Ignore
                </button>
              </div>
            );
          })}

        {/* Inline Wire-Type Picker after dropping a manual wire */}
        {pendingWire && (
          <div
            data-canvas-ui="true"
            style={{ left: pendingWire.x - 130, top: Math.max(8, pendingWire.y - 34) }}
            className="absolute z-30 flex items-center gap-1 rounded-md border border-[var(--ink)] bg-[var(--bg)] px-2 py-1 text-[11px] shadow-sm"
          >
            {(
              [
                ['serves', 'Serves'],
                ['returns_to', 'Folds back'],
                ['continues', 'Handoff'],
                ['supersedes', 'Supersedes'],
                ['competes_with', 'A/B'],
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                type="button"
                onClick={() => {
                  onCreateEdge(pendingWire.fromId, pendingWire.toId, kind);
                  setPendingWire(null);
                }}
                className="rounded px-1.5 py-0.5 text-[var(--ink)] hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0"
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPendingWire(null)}
              className="ml-1 text-[var(--muted)] hover:text-[var(--ink)] px-1 whitespace-nowrap shrink-0"
            >
              ×
            </button>
          </div>
        )}

        {/* Calm, Ultra-Readable 3-Line Editorial Chat Cards */}
        {layout.nodes.map((pos) => {
          const { node } = pos;
          const isSelected =
            selectedChatId === node.id || selectedChatIds.has(node.id);
          const isDraggingThis = draggingNode?.id === node.id;
          const isDropTarget = dropTargetId === node.id;
          const isAnchor = node.role === 'anchor';
          const isMargin = node.driftBand === 'margin' || node.quarantined;
          const isSpinOffCandidate = !isAnchor && !isMargin && node.driftScore >= 65;
          const isCollapsed = collapsedAnchorIds.has(node.id);
          const isDimmedByFocus =
            neighborIds !== null && !neighborIds.has(node.id);
          const tone = getRepoTone(node.repoId);

          const renderX =
            isDraggingThis && !draggingNode.reparentMode
              ? pos.x + draggingNode.dx
              : pos.x;
          const renderY =
            isDraggingThis && !draggingNode.reparentMode
              ? pos.y + draggingNode.dy
              : pos.y;

          // Single clearest footer cue per card (zero metric soup)
          const folded = chatEdgeMeta.folded.has(node.id);
          const contactFile = chatEdgeMeta.contactFileByChat.get(node.id);
          let footerCue = formatMinutesAgoShort(node.lastActiveMinutesAgo);
          let footerTone = 'text-[var(--muted)]';
          if (node.status === 'needs_you') {
            footerCue = 'Needs your call';
            footerTone = 'text-[var(--warning)] font-medium';
          } else if (isSpinOffCandidate) {
            footerCue = `${node.driftScore}% diverged · Spin off?`;
            footerTone = 'text-[var(--accent)] font-medium';
          } else if (folded) {
            footerCue = `Folded back · ${formatMinutesAgoShort(node.lastActiveMinutesAgo)}`;
            footerTone = 'text-[var(--accent)]';
          } else if (contactFile) {
            footerCue = `24h overlap · ${contactFile}`;
            footerTone = 'text-[var(--warning)]';
          } else if (node.yakShaveDepth >= 2) {
            footerCue = `Depth ${node.yakShaveDepth} detour`;
            footerTone = 'text-[var(--muted)]';
          } else if (node.role === 'dead_end') {
            footerCue = 'Superseded dead end';
          }

          return (
            <div
              key={node.id}
              data-chat-card="true"
              role="button"
              tabIndex={0}
              onMouseEnter={() => setHoveredChatId(node.id)}
              onMouseLeave={() =>
                setHoveredChatId((curr) => (curr === node.id ? null : curr))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectChat(node.id, e.shiftKey);
                }
              }}
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest('button')) return;
                e.stopPropagation();
                onSelectChat(node.id, e.shiftKey || e.metaKey || e.ctrlKey);
                setDraggingNode({
                  id: node.id,
                  startX: e.clientX,
                  startY: e.clientY,
                  dx: 0,
                  dy: 0,
                  reparentMode: e.shiftKey,
                });
              }}
              onDoubleClick={() => onOpenChat(node)}
              style={{
                left: renderX,
                top: renderY,
                width: pos.width,
                minHeight: pos.height,
                borderColor: isDropTarget
                  ? 'var(--accent)'
                  : isSelected
                    ? 'var(--ink)'
                    : isSpinOffCandidate
                      ? 'var(--accent)'
                      : isAnchor
                        ? 'var(--ink-secondary)'
                        : 'var(--border)',
                opacity: isDimmedByFocus ? 0.36 : isMargin && !isSelected ? 0.65 : 1,
              }}
              className={`group absolute rounded-lg border px-3.5 py-2.5 text-left transition-opacity ${
                isAnchor
                  ? 'bg-[var(--bg)] shadow-xs'
                  : isMargin
                    ? 'bg-[var(--bg-subtle)]'
                    : 'bg-[var(--bg)]'
              } ${isSelected ? 'ring-1 ring-[var(--ink)]' : ''}`}
            >
              {/* Subtle Hover-Only Connector Port */}
              <button
                type="button"
                aria-label={`Drag wire from ${node.title}`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  const sx = renderX + pos.width;
                  const sy = renderY + pos.height / 2;
                  setWiringFrom({ fromId: node.id, sx, sy, cx: sx, cy: sy });
                }}
                className="absolute -right-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border border-[var(--border)] bg-[var(--bg)] opacity-0 transition-opacity group-hover:opacity-100 hover:border-[var(--accent)] hover:bg-[var(--accent-subtle)]"
                title="Drag to link with another chat"
              />

              {/* Line 1: Repo + Role / Drift */}
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--muted)]">
                <span className="truncate" style={{ color: tone.ink }}>
                  {node.repoId}
                </span>
                {isAnchor ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleCollapseAnchor(node.id);
                    }}
                    className="text-[11px] text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                  >
                    {isCollapsed ? 'Expand' : 'Collapse'}
                  </button>
                ) : (
                  <span>{node.driftScore}%</span>
                )}
              </div>

              {/* Line 2: Clear Title */}
              <div
                className={`mt-1 leading-snug text-[var(--ink)] line-clamp-2 ${
                  isAnchor
                    ? 'font-editorial text-[15px] font-medium'
                    : 'text-[13px] font-medium'
                }`}
              >
                {node.title}
              </div>

              {/* Line 3: Single Meaningful Signal */}
              <div className={`mt-1.5 truncate text-[11px] ${footerTone}`}>
                {isAnchor
                  ? node.originAnchorId
                    ? 'Spun-off project'
                    : CHAT_ROLE_LABELS.anchor
                  : footerCue}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
