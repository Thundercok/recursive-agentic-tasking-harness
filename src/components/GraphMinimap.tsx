import { useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { GraphBounds, ViewportTransform } from '../engine/graphLayout';
import type { PositionedNode, WorkNodeStatus } from '../engine/workGraph';
import type { UnifiedGraphLayout } from '../engine/unifiedGraph';
import { computeMinimapModel, minimapPointToTransform } from '../engine/workGraphTriage';
import { MapLand } from './MapLand';

interface GraphMinimapProps {
  nodes: readonly PositionedNode[];
  /** The areas behind the steps, when the repo has them. */
  areas: UnifiedGraphLayout | null;
  bounds: GraphBounds;
  transform: ViewportTransform;
  viewportWidth: number;
  viewportHeight: number;
  selectedIds: readonly string[];
  liftedAboveDock?: boolean;
  onPanToTransform: (next: ViewportTransform) => void;
}

const MAP_WIDTH = 188;
const MAP_HEIGHT = 112;

function miniNodeFill(status: WorkNodeStatus, isSelected: boolean): string {
  if (isSelected) return 'var(--ink)';
  switch (status) {
    case 'needs_you':
      return 'var(--accent)';
    case 'red':
      return 'var(--danger)';
    case 'running':
      return 'var(--ink-secondary)';
    case 'proven':
      return 'var(--ok)';
    case 'queued':
      return 'var(--muted)';
    default:
      return 'var(--border)';
  }
}

export function GraphMinimap({
  nodes,
  areas,
  bounds,
  transform,
  viewportWidth,
  viewportHeight,
  selectedIds,
  liftedAboveDock = false,
  onPanToTransform,
}: GraphMinimapProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);

  const model = useMemo(
    () =>
      computeMinimapModel({
        nodes,
        bounds,
        transform,
        viewportWidth,
        viewportHeight,
        mapWidth: MAP_WIDTH,
        mapHeight: MAP_HEIGHT,
      }),
    [bounds, nodes, transform, viewportHeight, viewportWidth]
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const panFromClient = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mapX = clientX - rect.left;
    const mapY = clientY - rect.top;
    const next = minimapPointToTransform({
      mapX,
      mapY,
      model,
      currentScale: transform.scale,
      viewportWidth,
      viewportHeight,
    });
    onPanToTransform(next);
  };

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    e.stopPropagation();
    e.preventDefault();
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    panFromClient(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return;
    e.stopPropagation();
    panFromClient(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    e.stopPropagation();
    draggingRef.current = false;
  };

  if (nodes.length === 0) return null;

  return (
    <div
      data-testid="graph-minimap"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className={`pointer-events-auto absolute right-4 z-20 hidden lg:block overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--bg)]/95 shadow-[0_2px_10px_rgba(20,20,19,0.06)] transition-[bottom] duration-150 hud ${
        liftedAboveDock ? 'bottom-[152px]' : 'bottom-4'
      }`}
    >
      <svg
        ref={svgRef}
        role="img"
        aria-label="Work graph minimap. Click or drag to pan canvas."
        width={MAP_WIDTH}
        height={MAP_HEIGHT}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="block cursor-crosshair select-none"
      >
        {areas && (
          <g
            className="map-land"
            transform={`translate(${model.offsetX - model.worldMinX * model.scale} ${model.offsetY - model.worldMinY * model.scale}) scale(${model.scale})`}
          >
            <MapLand layout={areas} />
          </g>
        )}

        {/* Subtle graph nodes */}
        {model.nodes.map((n) => {
          const isSel = selectedSet.has(n.id);
          return (
            <rect
              key={n.id}
              x={n.x}
              y={n.y}
              width={n.width}
              height={n.height}
              rx={1.5}
              fill={miniNodeFill(n.status, isSel)}
              fillOpacity={
                isSel || n.status === 'needs_you' || n.status === 'red' ? 0.95 : 0.65
              }
            />
          );
        })}

        {/* Current viewport lens */}
        <rect
          data-testid="minimap-viewport-rect"
          x={model.viewport.x}
          y={model.viewport.y}
          width={model.viewport.width}
          height={model.viewport.height}
          rx={2}
          fill="var(--accent)"
          fillOpacity={0.08}
          stroke="var(--ink-secondary)"
          strokeOpacity={0.7}
          strokeWidth={1.2}
        />
      </svg>
    </div>
  );
}
