import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeFitViewport,
  computeGraphLayout,
  type GraphLayout,
  type ViewportTransform,
} from '../engine/graphLayout';
import { formatStepCheckResult, formatStepStatusWord } from '../engine/runsModel';
import type { TreeData } from '../engine/treeView';

interface GraphCanvasProps {
  tree: TreeData;
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  layout?: GraphLayout;
}

const MIN_GRAPH_SCALE = 1.0;
const MAX_GRAPH_SCALE = 1.8;

function nodeDisplayGoal(item: GraphLayout['nodes'][number], tree: TreeData): string {
  const raw = item.isRoot ? item.node.goal?.trim() || tree.goal : item.node.goal;
  return (raw || tree.goal || '').split('\n')[0];
}

function statusWordClass(status: string): string {
  if (status === 'needs_you') return 'text-[var(--warning)] font-medium';
  if (status === 'failed') return 'text-[var(--danger)] font-medium';
  return 'text-[var(--muted)]';
}

function edgeStroke(status: string): string {
  if (status === 'failed') return 'var(--danger)';
  if (status === 'needs_you') return 'var(--warning)';
  return 'var(--border)';
}

export function GraphCanvas({
  tree,
  selectedNodeId,
  onSelectNode,
  layout: externalLayout,
}: GraphCanvasProps) {
  const layout = useMemo(() => externalLayout ?? computeGraphLayout(tree), [externalLayout, tree]);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 880, height: 520 });
  const [transform, setTransform] = useState<ViewportTransform>({ x: 24, y: 24, scale: 1.0 });
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{ clientX: number; clientY: number; x: number; y: number } | null>(
    null
  );
  const lastFitKeyRef = useRef('');

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const key = `${tree.id}:${layout.nodes.length}:${Math.round(viewportSize.width / 24)}:${Math.round(viewportSize.height / 24)}`;
    if (lastFitKeyRef.current !== key) {
      lastFitKeyRef.current = key;
      const fit = computeFitViewport(layout.bounds, viewportSize.width, viewportSize.height, 24);
      if (fit.scale < MIN_GRAPH_SCALE) {
        const contentHeight = Math.max(1, layout.bounds.maxY - layout.bounds.minY);
        const y =
          contentHeight + 48 <= viewportSize.height
            ? Math.round((viewportSize.height - contentHeight) / 2 - layout.bounds.minY)
            : Math.round(24 - layout.bounds.minY);
        setTransform({
          scale: MIN_GRAPH_SCALE,
          x: Math.round(24 - layout.bounds.minX),
          y,
        });
      } else {
        setTransform(fit);
      }
    }
  }, [layout.bounds, layout.nodes.length, tree.id, viewportSize.height, viewportSize.width]);

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pointerX = e.clientX - rect.left;
    const pointerY = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    setTransform((prev) => {
      const nextScale = Number(
        Math.max(MIN_GRAPH_SCALE, Math.min(MAX_GRAPH_SCALE, prev.scale * factor)).toFixed(3)
      );
      const worldX = (pointerX - prev.x) / prev.scale;
      const worldY = (pointerY - prev.y) / prev.scale;
      return {
        scale: nextScale,
        x: Math.round(pointerX - worldX * nextScale),
        y: Math.round(pointerY - worldY * nextScale),
      };
    });
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button')) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
      dragOriginRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        x: transform.x,
        y: transform.y,
      };
    },
    [transform.x, transform.y]
  );

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    setTransform((prev) => ({
      ...prev,
      x: Math.round(origin.x + (e.clientX - origin.clientX)),
      y: Math.round(origin.y + (e.clientY - origin.clientY)),
    }));
  }, []);

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return;
    dragOriginRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }, []);

  const svgWidth = Math.max(layout.bounds.maxX + 120, 1000);
  const svgHeight = Math.max(layout.bounds.maxY + 120, 640);

  return (
    <>
      {/* Below 768px: readable vertical list of steps instead of a shrunk graph */}
      <div
        data-testid="mobile-step-list"
        aria-label="Run steps"
        className="h-full overflow-y-auto px-4 py-4 md:hidden"
      >
        <div className="space-y-2.5">
          {layout.nodes.map((item) => {
            const n = item.node;
            const isSelected = n.id === selectedNodeId;
            const statusWord = formatStepStatusWord(n.status);
            const checkResult = formatStepCheckResult(
              n,
              item.isRoot ? tree.root_check : undefined
            );
            const showCheckSeparately = checkResult && checkResult !== statusWord;

            return (
              <button
                key={n.id}
                type="button"
                data-testid={`mobile-step-${n.id}`}
                aria-pressed={isSelected}
                onClick={() => onSelectNode(n.id)}
                className={`flex w-full flex-col gap-1.5 rounded-[8px] border bg-[var(--bg)] px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                  isSelected
                    ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
                    : n.status === 'failed'
                      ? 'border-[var(--danger)]'
                      : n.status === 'needs_you'
                        ? 'border-[var(--warning)]'
                        : 'border-[var(--border)] hover:border-[var(--muted)]'
                }`}
              >
                <span className="line-clamp-2 text-[14px] font-medium leading-[1.35] text-[var(--ink)]">
                  {nodeDisplayGoal(item, tree)}
                </span>
                <span className="flex items-center justify-between gap-2 text-[12px] leading-[1.3]">
                  <span className={statusWordClass(n.status)}>{statusWord}</span>
                  {showCheckSeparately && (
                    <span
                      className={
                        checkResult === 'check failed'
                          ? 'text-[var(--danger)]'
                          : 'text-[var(--muted)]'
                      }
                    >
                      {checkResult}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 768px and wider: pannable graph with minimum scale 1.0 so text never shrinks below 12px */}
      <div
        ref={viewportRef}
        data-testid="run-graph-canvas"
        data-scale={transform.scale}
        aria-label="Run steps"
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`relative hidden h-full w-full overflow-hidden bg-[var(--bg)] select-none md:block ${
          dragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <div
          style={{
            transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
            transformOrigin: '0 0',
            width: svgWidth,
            height: svgHeight,
          }}
          className="relative"
        >
          <svg
            width={svgWidth}
            height={svgHeight}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-visible"
          >
            <defs>
              <marker
                id="rat-edge-arrow"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--border)" />
              </marker>
            </defs>
            {layout.edges.map((edge) => (
              <path
                key={edge.id}
                d={edge.path}
                fill="none"
                stroke={edgeStroke(edge.status)}
                strokeWidth={1.5}
                markerEnd="url(#rat-edge-arrow)"
              />
            ))}
          </svg>

          {layout.nodes.map((item) => {
            const n = item.node;
            const isSelected = n.id === selectedNodeId;
            const statusWord = formatStepStatusWord(n.status);
            const checkResult = formatStepCheckResult(
              n,
              item.isRoot ? tree.root_check : undefined
            );
            const showCheckSeparately = checkResult && checkResult !== statusWord;

            return (
              <button
                key={n.id}
                type="button"
                data-testid={`graph-node-${n.id}`}
                aria-pressed={isSelected}
                onClick={() => onSelectNode(n.id)}
                style={{
                  left: item.x,
                  top: item.y,
                  width: item.width,
                  height: item.height,
                }}
                className={`absolute flex flex-col justify-between rounded-[8px] border bg-[var(--bg)] px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                  isSelected
                    ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
                    : n.status === 'failed'
                      ? 'border-[var(--danger)]'
                      : n.status === 'needs_you'
                        ? 'border-[var(--warning)]'
                        : 'border-[var(--border)] hover:border-[var(--muted)]'
                }`}
              >
                <span className="line-clamp-2 text-[14px] font-medium leading-[1.35] text-[var(--ink)]">
                  {nodeDisplayGoal(item, tree)}
                </span>

                <span className="flex items-center justify-between gap-2 text-[12px] leading-[1.3]">
                  <span className={statusWordClass(n.status)}>{statusWord}</span>
                  {showCheckSeparately && (
                    <span
                      className={
                        checkResult === 'check failed'
                          ? 'text-[var(--danger)]'
                          : 'text-[var(--muted)]'
                      }
                    >
                      {checkResult}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
