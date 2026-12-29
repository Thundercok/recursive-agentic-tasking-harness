import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeCenterOnNodeTransform,
  computePinchTransform,
  computeResponsiveFitViewport,
  computeZoomAroundPoint,
  exceededPanThreshold,
  GRAPH_MAX_SCALE,
  GRAPH_MIN_SCALE_AUTHOR,
  GRAPH_MIN_SCALE_TOUCH,
  type Point2D,
} from '../engine/graphGestures';
import {
  computeGraphLayout,
  type GraphLayout,
  type ViewportTransform,
} from '../engine/graphLayout';
import { formatStepCheckResult, formatStepStatusWord } from '../engine/runsModel';
import type { TreeData, TreeEvent } from '../engine/treeView';
import {
  filterStepNodes,
  findIssueNodeIds,
  formatActivityTimeline,
  pickNextIssueNodeId,
  type ActivityTimelineItem,
  type StepListFilter,
} from '../engine/uiMode';

const STEP_FILTERS: Array<{ id: StepListFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'issues', label: 'Issues' },
  { id: 'active', label: 'Active' },
  { id: 'done', label: 'Done' },
];

interface GraphCanvasProps {
  tree: TreeData;
  events?: TreeEvent[];
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  onClearSelection?: () => void;
  layout?: GraphLayout;
  superviseMode?: boolean;
}

function nodeDisplayGoal(item: GraphLayout['nodes'][number], tree: TreeData): string {
  const raw = item.isRoot ? item.node.goal?.trim() || tree.goal : item.node.goal;
  return (raw || tree.goal || '').split('\n')[0];
}

function statusWordClass(status: string): string {
  if (status === 'needs_you') return 'text-[var(--warning)] font-medium';
  if (status === 'failed') return 'text-[var(--danger)] font-medium';
  return 'text-[var(--muted)]';
}

function activityToneClass(tone: ActivityTimelineItem['tone']): string {
  if (tone === 'warning') return 'text-[var(--warning)] font-medium';
  if (tone === 'danger') return 'text-[var(--danger)] font-medium';
  if (tone === 'accent') return 'text-[var(--accent)] font-medium';
  return 'text-[var(--muted)]';
}

function edgeStroke(status: string): string {
  if (status === 'failed') return 'var(--danger)';
  if (status === 'needs_you') return 'var(--warning)';
  return 'var(--border)';
}

export function GraphCanvas({
  tree,
  events = [],
  selectedNodeId,
  onSelectNode,
  onClearSelection,
  layout: externalLayout,
  superviseMode = false,
}: GraphCanvasProps) {
  const layout = useMemo(() => externalLayout ?? computeGraphLayout(tree), [externalLayout, tree]);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 880, height: 520 });
  const [transform, setTransform] = useState<ViewportTransform>({ x: 24, y: 24, scale: 1.0 });
  const [dragging, setDragging] = useState(false);
  const [viewMode, setViewMode] = useState<'graph' | 'steps' | 'activity'>('graph');
  const [stepFilter, setStepFilter] = useState<StepListFilter>('all');

  const transformRef = useRef<ViewportTransform>(transform);
  transformRef.current = transform;

  const activePointersRef = useRef<Map<number, { clientX: number; clientY: number }>>(new Map());
  const panOriginRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    x: number;
    y: number;
    moved: boolean;
    isBackground: boolean;
  } | null>(null);
  const pinchOriginRef = useRef<{
    startDistance: number;
    startMidpoint: Point2D;
    startTransform: ViewportTransform;
  } | null>(null);
  const suppressNextClickRef = useRef(false);
  const lastFitKeyRef = useRef('');

  const minScale = superviseMode ? GRAPH_MIN_SCALE_TOUCH : GRAPH_MIN_SCALE_AUTHOR;
  const bottomInset = superviseMode ? 76 : 0;

  const issueNodeIds = useMemo(() => findIssueNodeIds(tree), [tree]);
  const activityItems = useMemo(() => formatActivityTimeline(events, tree), [events, tree]);

  useEffect(() => {
    if (!superviseMode) {
      setViewMode('graph');
    }
  }, [superviseMode]);

  useEffect(() => {
    setStepFilter('all');
  }, [tree.id]);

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
  }, [viewMode, superviseMode]);

  const applyFit = useCallback(() => {
    const fit = computeResponsiveFitViewport(layout.bounds, viewportSize.width, viewportSize.height, {
      padding: 24,
      minScale,
      maxScale: 1.0,
      bottomInset,
    });
    setTransform(fit);
  }, [bottomInset, layout.bounds, minScale, viewportSize.height, viewportSize.width]);

  useEffect(() => {
    const key = `${tree.id}:${layout.nodes.length}:${superviseMode ? 's' : 'a'}:${Math.round(viewportSize.width / 24)}:${Math.round(viewportSize.height / 24)}`;
    if (lastFitKeyRef.current !== key) {
      lastFitKeyRef.current = key;
      applyFit();
    }
  }, [applyFit, layout.nodes.length, superviseMode, tree.id, viewportSize.height, viewportSize.width]);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const focal: Point2D = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
      const factor = e.deltaY < 0 ? 1.08 : 0.92;
      setTransform((prev) =>
        computeZoomAroundPoint(prev, prev.scale * factor, focal, minScale, GRAPH_MAX_SCALE)
      );
    },
    [minScale]
  );

  const handleZoomBy = useCallback(
    (factor: number) => {
      const focal: Point2D = {
        x: viewportSize.width / 2,
        y: Math.max(80, (viewportSize.height - bottomInset) / 2),
      };
      setTransform((prev) =>
        computeZoomAroundPoint(prev, prev.scale * factor, focal, minScale, GRAPH_MAX_SCALE)
      );
    },
    [bottomInset, minScale, viewportSize.height, viewportSize.width]
  );

  const handleNextIssue = useCallback(() => {
    const nextId = pickNextIssueNodeId(tree, selectedNodeId);
    if (!nextId) return;
    const item = layout.nodes.find((n) => n.node.id === nextId);
    if (item && viewMode === 'graph') {
      const targetScale = Math.max(transformRef.current.scale, 0.85);
      const sheetClearance =
        superviseMode && viewportSize.width < 1024
          ? Math.round(viewportSize.height * 0.54)
          : bottomInset;
      setTransform(
        computeCenterOnNodeTransform({
          nodeX: item.x,
          nodeY: item.y,
          nodeWidth: item.width,
          nodeHeight: item.height,
          viewportWidth: viewportSize.width,
          viewportHeight: viewportSize.height,
          scale: targetScale,
          bottomInset: sheetClearance,
        })
      );
    }
    onSelectNode(nextId);
  }, [
    bottomInset,
    layout.nodes,
    onSelectNode,
    selectedNodeId,
    superviseMode,
    tree,
    viewMode,
    viewportSize.height,
    viewportSize.width,
  ]);

  const beginPinchFromPointers = useCallback((el: HTMLDivElement) => {
    const pts = Array.from(activePointersRef.current.values());
    if (pts.length < 2) return;
    const rect = el.getBoundingClientRect();
    const [p1, p2] = pts;
    const dist = Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY);
    const midpoint: Point2D = {
      x: (p1.clientX + p2.clientX) / 2 - rect.left,
      y: (p1.clientY + p2.clientY) / 2 - rect.top,
    };
    pinchOriginRef.current = {
      startDistance: Math.max(1, dist),
      startMidpoint: midpoint,
      startTransform: transformRef.current,
    };
    panOriginRef.current = null;
    setDragging(true);
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-graph-hud="true"]')) return;
      if (!superviseMode && target?.closest('button')) return;

      activePointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

      if (activePointersRef.current.size === 2) {
        suppressNextClickRef.current = true;
        beginPinchFromPointers(e.currentTarget);
        return;
      }

      if (activePointersRef.current.size === 1) {
        pinchOriginRef.current = null;
        const isBackground = !target?.closest('button');
        panOriginRef.current = {
          pointerId: e.pointerId,
          clientX: e.clientX,
          clientY: e.clientY,
          x: transformRef.current.x,
          y: transformRef.current.y,
          moved: false,
          isBackground,
        };
        if (isBackground) {
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          setDragging(true);
        }
      }
    },
    [beginPinchFromPointers, superviseMode]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!activePointersRef.current.has(e.pointerId)) return;
      activePointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

      const pinch = pinchOriginRef.current;
      if (pinch && activePointersRef.current.size >= 2) {
        const pts = Array.from(activePointersRef.current.values());
        const rect = e.currentTarget.getBoundingClientRect();
        const [p1, p2] = pts;
        const currentDistance = Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY);
        const currentMidpoint: Point2D = {
          x: (p1.clientX + p2.clientX) / 2 - rect.left,
          y: (p1.clientY + p2.clientY) / 2 - rect.top,
        };
        setTransform(
          computePinchTransform({
            startTransform: pinch.startTransform,
            startDistance: pinch.startDistance,
            startMidpoint: pinch.startMidpoint,
            currentDistance,
            currentMidpoint,
            minScale,
            maxScale: GRAPH_MAX_SCALE,
          })
        );
        return;
      }

      const origin = panOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      const dx = e.clientX - origin.clientX;
      const dy = e.clientY - origin.clientY;
      if (!origin.moved) {
        if (!exceededPanThreshold(dx, dy)) return;
        origin.moved = true;
        suppressNextClickRef.current = true;
        setDragging(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
      setTransform((prev) => ({
        ...prev,
        x: Math.round(origin.x + dx),
        y: Math.round(origin.y + dy),
      }));
    },
    [minScale]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const origin = panOriginRef.current;
      const wasBackgroundTap =
        Boolean(origin) &&
        origin?.pointerId === e.pointerId &&
        !origin.moved &&
        origin.isBackground &&
        !pinchOriginRef.current &&
        activePointersRef.current.size === 1;

      activePointersRef.current.delete(e.pointerId);
      if (activePointersRef.current.size < 2) {
        pinchOriginRef.current = null;
      }
      if (panOriginRef.current?.pointerId === e.pointerId) {
        panOriginRef.current = null;
      }
      if (activePointersRef.current.size === 0) {
        setDragging(false);
      }
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      if (wasBackgroundTap && e.detail < 2 && selectedNodeId && onClearSelection) {
        onClearSelection();
      }
    },
    [onClearSelection, selectedNodeId]
  );

  const handleCanvasDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!superviseMode) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button') || target?.closest('[data-graph-hud="true"]')) return;
      applyFit();
    },
    [applyFit, superviseMode]
  );

  const handleNodeClick = useCallback(
    (nodeId: string) => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      onSelectNode(nodeId);
    },
    [onSelectNode]
  );

  const handleNodeDoubleClick = useCallback(
    (nodeId: string) => {
      if (!superviseMode) return;
      const item = layout.nodes.find((n) => n.node.id === nodeId);
      if (!item) return;
      const sheetClearance =
        viewportSize.width < 1024 ? Math.round(viewportSize.height * 0.54) : bottomInset;
      setTransform(
        computeCenterOnNodeTransform({
          nodeX: item.x,
          nodeY: item.y,
          nodeWidth: item.width,
          nodeHeight: item.height,
          viewportWidth: viewportSize.width,
          viewportHeight: viewportSize.height,
          scale: Math.max(transformRef.current.scale, 1.0),
          bottomInset: sheetClearance,
        })
      );
      onSelectNode(nodeId);
    },
    [bottomInset, layout.nodes, onSelectNode, superviseMode, viewportSize.height, viewportSize.width]
  );

  const svgWidth = Math.max(layout.bounds.maxX + 120, 1000);
  const svgHeight = Math.max(layout.bounds.maxY + 120, 640);

  const filteredStepItems = useMemo(() => {
    if (!superviseMode || stepFilter === 'all') return layout.nodes;
    const allowed = new Set(
      filterStepNodes(
        layout.nodes.map((item) => item.node),
        stepFilter
      ).map((n) => n.id)
    );
    return layout.nodes.filter((item) => allowed.has(item.node.id));
  }, [layout.nodes, stepFilter, superviseMode]);

  const renderStepList = (extraClass: string) => (
    <div
      data-testid="mobile-step-list"
      aria-label="Run steps"
      className={`h-full overflow-y-auto px-4 py-4 ${superviseMode ? 'pb-24' : ''} ${extraClass}`}
    >
      <div className="mx-auto max-w-[720px] space-y-2.5">
        {superviseMode && layout.nodes.length >= 2 && (
          <div
            role="group"
            aria-label="Filter steps"
            data-testid="steps-filter-bar"
            className="grid grid-cols-4 gap-0.5 rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5"
          >
            {STEP_FILTERS.map((tab) => {
              const active = stepFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  data-testid={`steps-filter-${tab.id}`}
                  onClick={() => setStepFilter(tab.id)}
                  className={`min-h-[44px] rounded-[5px] px-2 text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--bg)] text-[var(--ink)] shadow-xs'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}

        {filteredStepItems.length === 0 ? (
          <p className="py-8 text-center text-[13px] text-[var(--muted)]">
            No steps match this filter.
          </p>
        ) : (
          filteredStepItems.map((item) => {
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
                className={`flex min-h-[56px] w-full flex-col gap-1.5 rounded-[8px] border bg-[var(--bg)] px-3.5 py-3 text-left transition-colors cursor-pointer ${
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
          })
        )}
      </div>
    </div>
  );

  const renderActivityFeed = () => (
    <div
      data-testid="supervise-activity-feed"
      aria-label="Run activity"
      className="h-full overflow-y-auto px-4 py-4 pb-24"
    >
      <div className="mx-auto max-w-[720px] space-y-2">
        {activityItems.length === 0 ? (
          <p className="py-8 text-center text-[13px] text-[var(--muted)]">
            No execution events recorded yet.
          </p>
        ) : (
          activityItems.map((item) => {
            const isSelected = Boolean(item.nodeId && item.nodeId === selectedNodeId);
            const inner = (
              <>
                <div className="flex items-center justify-between gap-2 text-[12px] leading-[1.3]">
                  <span className={activityToneClass(item.tone)}>{item.label}</span>
                  <span className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
                    #{item.seq}
                  </span>
                </div>
                {item.nodeTitle && (
                  <div className="line-clamp-2 text-[14px] font-medium leading-[1.35] text-[var(--ink)]">
                    {item.nodeTitle}
                  </div>
                )}
                {item.detail && (
                  <div className="whitespace-pre-wrap text-[13px] leading-[1.45] text-[var(--ink-secondary)]">
                    {item.detail}
                  </div>
                )}
              </>
            );

            if (item.nodeId) {
              const targetNodeId = item.nodeId;
              return (
                <button
                  key={`${item.seq}-${item.kind}`}
                  type="button"
                  data-testid={`activity-event-${item.seq}`}
                  aria-pressed={isSelected}
                  onClick={() => onSelectNode(targetNodeId)}
                  className={`flex min-h-[56px] w-full flex-col gap-1 rounded-[8px] border bg-[var(--bg)] px-3.5 py-3 text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
                      : item.tone === 'danger'
                        ? 'border-[var(--danger)]/60'
                        : item.tone === 'warning'
                          ? 'border-[var(--warning)]/60'
                          : 'border-[var(--border)] hover:border-[var(--muted)]'
                  }`}
                >
                  {inner}
                </button>
              );
            }

            return (
              <div
                key={`${item.seq}-${item.kind}`}
                data-testid={`activity-event-${item.seq}`}
                className="flex flex-col gap-1 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5"
              >
                {inner}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  const showStepsOnly = superviseMode && viewMode === 'steps';
  const showActivityOnly = superviseMode && viewMode === 'activity';

  return (
    <div className="relative h-full w-full overflow-hidden">
      {/* Author mode < 768px fallback OR Supervise mode Steps / Activity view */}
      {superviseMode ? (
        showStepsOnly ? (
          renderStepList('block')
        ) : showActivityOnly ? (
          renderActivityFeed()
        ) : null
      ) : (
        renderStepList('md:hidden')
      )}

      {/* Interactive Graph Canvas: always shown in Supervise (Graph view) and >= 768px in Author */}
      {!showStepsOnly && !showActivityOnly && (
        <div
          ref={viewportRef}
          data-testid="run-graph-canvas"
          data-scale={transform.scale}
          aria-label="Run steps"
          onWheel={handleWheel}
          onDoubleClick={handleCanvasDoubleClick}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`relative h-full w-full touch-none overflow-hidden bg-[var(--bg)] select-none ${
            superviseMode ? 'block' : 'hidden md:block'
          } ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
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
                  onClick={() => handleNodeClick(n.id)}
                  onDoubleClick={() => handleNodeDoubleClick(n.id)}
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
      )}

      {/* Supervise Mode touch graph controls (floating bottom bar, >= 44px targets) */}
      {superviseMode && (
        <div
          data-graph-hud="true"
          data-testid="supervise-graph-controls"
          style={{ bottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}
          className="pointer-events-none absolute inset-x-3 z-20 flex justify-center"
        >
          <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--bg)]/95 p-1.5 shadow-md backdrop-blur-sm">
            <div
              role="group"
              aria-label="Run layout"
              className="flex items-center rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5"
            >
              <button
                type="button"
                data-testid="supervise-view-graph-btn"
                aria-pressed={viewMode === 'graph'}
                onClick={() => setViewMode('graph')}
                className={`min-h-[44px] rounded-[6px] px-3 text-[13px] font-medium whitespace-nowrap cursor-pointer ${
                  viewMode === 'graph'
                    ? 'bg-[var(--bg)] text-[var(--ink)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                Graph
              </button>
              <button
                type="button"
                data-testid="supervise-view-steps-btn"
                aria-pressed={viewMode === 'steps'}
                onClick={() => setViewMode('steps')}
                className={`min-h-[44px] rounded-[6px] px-3 text-[13px] font-medium whitespace-nowrap cursor-pointer ${
                  viewMode === 'steps'
                    ? 'bg-[var(--bg)] text-[var(--ink)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                Steps
              </button>
              <button
                type="button"
                data-testid="supervise-view-activity-btn"
                aria-pressed={viewMode === 'activity'}
                onClick={() => setViewMode('activity')}
                className={`min-h-[44px] rounded-[6px] px-3 text-[13px] font-medium whitespace-nowrap cursor-pointer ${
                  viewMode === 'activity'
                    ? 'bg-[var(--bg)] text-[var(--ink)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                Activity
              </button>
            </div>

            {issueNodeIds.length > 0 && (
              <button
                type="button"
                data-testid="supervise-next-issue-btn"
                onClick={handleNextIssue}
                className="min-h-[44px] rounded-[7px] bg-[var(--accent-subtle)] px-3.5 text-[13px] font-medium whitespace-nowrap text-[var(--accent)] tabular-nums hover:opacity-90 cursor-pointer"
              >
                Next issue ({issueNodeIds.length})
              </button>
            )}

            {viewMode === 'graph' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Zoom out"
                  data-testid="graph-zoom-out-btn"
                  onClick={() => handleZoomBy(0.84)}
                  className="min-h-[44px] min-w-[44px] rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  −
                </button>
                <button
                  type="button"
                  data-testid="graph-fit-btn"
                  onClick={applyFit}
                  className="min-h-[44px] rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Fit
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  data-testid="graph-zoom-in-btn"
                  onClick={() => handleZoomBy(1.18)}
                  className="min-h-[44px] min-w-[44px] rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  +
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
