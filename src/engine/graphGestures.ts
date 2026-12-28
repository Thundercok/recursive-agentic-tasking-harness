import type { GraphBounds, ViewportTransform } from './graphLayout';

export const GRAPH_MIN_SCALE_AUTHOR = 1.0;
export const GRAPH_MIN_SCALE_TOUCH = 0.45;
export const GRAPH_MAX_SCALE = 1.8;
export const PAN_DRAG_THRESHOLD_PX = 8;

export interface Point2D {
  x: number;
  y: number;
}

export function clampScale(
  scale: number,
  minScale = GRAPH_MIN_SCALE_TOUCH,
  maxScale = GRAPH_MAX_SCALE
): number {
  const clamped = Math.max(minScale, Math.min(maxScale, scale));
  return Number(clamped.toFixed(3));
}

export function exceededPanThreshold(
  dx: number,
  dy: number,
  thresholdPx = PAN_DRAG_THRESHOLD_PX
): boolean {
  return Math.hypot(dx, dy) >= thresholdPx;
}

/**
 * Zoom around a focal point in viewport coordinates while keeping the world
 * point under that focal point fixed on screen.
 */
export function computeZoomAroundPoint(
  prev: ViewportTransform,
  targetScale: number,
  focal: Point2D,
  minScale = GRAPH_MIN_SCALE_TOUCH,
  maxScale = GRAPH_MAX_SCALE
): ViewportTransform {
  const nextScale = clampScale(targetScale, minScale, maxScale);
  const worldX = (focal.x - prev.x) / prev.scale;
  const worldY = (focal.y - prev.y) / prev.scale;
  return {
    scale: nextScale,
    x: Math.round(focal.x - worldX * nextScale),
    y: Math.round(focal.y - worldY * nextScale),
  };
}

/**
 * Compute new viewport transform for a two-finger pinch gesture given the
 * initial transform, initial two-pointer distance/midpoint, and current
 * two-pointer distance/midpoint (all in viewport-relative pixels).
 */
export function computePinchTransform(params: {
  startTransform: ViewportTransform;
  startDistance: number;
  startMidpoint: Point2D;
  currentDistance: number;
  currentMidpoint: Point2D;
  minScale?: number;
  maxScale?: number;
}): ViewportTransform {
  const {
    startTransform,
    startDistance,
    startMidpoint,
    currentDistance,
    currentMidpoint,
    minScale = GRAPH_MIN_SCALE_TOUCH,
    maxScale = GRAPH_MAX_SCALE,
  } = params;

  const safeStartDist = Math.max(1, startDistance);
  const ratio = Math.max(0.1, currentDistance) / safeStartDist;
  const nextScale = clampScale(startTransform.scale * ratio, minScale, maxScale);

  const worldMidX = (startMidpoint.x - startTransform.x) / startTransform.scale;
  const worldMidY = (startMidpoint.y - startTransform.y) / startTransform.scale;

  return {
    scale: nextScale,
    x: Math.round(currentMidpoint.x - worldMidX * nextScale),
    y: Math.round(currentMidpoint.y - worldMidY * nextScale),
  };
}

/**
 * Fit the DAG cleanly inside the viewport with a configurable minimum scale.
 * In Supervise Mode (`minScale = 0.45`), multi-column DAGs fit the full graph
 * in view on portrait tablets instead of cropping off the right edge.
 */
export function computeResponsiveFitViewport(
  bounds: GraphBounds,
  viewportWidth: number,
  viewportHeight: number,
  options: {
    padding?: number;
    minScale?: number;
    maxScale?: number;
    bottomInset?: number;
  } = {}
): ViewportTransform {
  const padding = options.padding ?? 24;
  const minScale = options.minScale ?? GRAPH_MIN_SCALE_TOUCH;
  const maxScale = options.maxScale ?? 1.0;
  const bottomInset = options.bottomInset ?? 0;

  const usableWidth = Math.max(120, viewportWidth - padding * 2);
  const usableHeight = Math.max(120, viewportHeight - padding * 2 - bottomInset);
  const contentWidth = Math.max(1, bounds.maxX - bounds.minX);
  const contentHeight = Math.max(1, bounds.maxY - bounds.minY);

  const rawFit = Math.min(usableWidth / contentWidth, usableHeight / contentHeight, maxScale);
  const scale = clampScale(rawFit, minScale, maxScale);

  const scaledW = contentWidth * scale;
  const scaledH = contentHeight * scale;

  const x =
    scaledW <= usableWidth
      ? Math.round((viewportWidth - scaledW) / 2 - bounds.minX * scale)
      : Math.round(padding - bounds.minX * scale);

  const availableH = Math.max(120, viewportHeight - bottomInset);
  const y =
    scaledH <= usableHeight
      ? Math.round((availableH - scaledH) / 2 - bounds.minY * scale)
      : Math.round(padding - bounds.minY * scale);

  return { x, y, scale };
}

/**
 * Center a specific node card in the visible viewport area (accounting for
 * optional bottom sheet inset).
 */
export function computeCenterOnNodeTransform(params: {
  nodeX: number;
  nodeY: number;
  nodeWidth: number;
  nodeHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  scale: number;
  bottomInset?: number;
}): ViewportTransform {
  const {
    nodeX,
    nodeY,
    nodeWidth,
    nodeHeight,
    viewportWidth,
    viewportHeight,
    scale,
    bottomInset = 0,
  } = params;
  const usableHeight = Math.max(120, viewportHeight - bottomInset);
  const centerX = nodeX + nodeWidth / 2;
  const centerY = nodeY + nodeHeight / 2;
  return {
    scale,
    x: Math.round(viewportWidth / 2 - centerX * scale),
    y: Math.round(usableHeight / 2 - centerY * scale),
  };
}

/**
 * Zoom and center onto a clicked node inside the remaining canvas viewport
 * (e.g., while a wide chat panel is open), keeping the full node card clearly
 * legible with surrounding breathing room for its ports and connected edges.
 */
export function computeFocusNodeTransform(params: {
  nodeX: number;
  nodeY: number;
  nodeWidth: number;
  nodeHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  bottomInset?: number;
  paddingX?: number;
  paddingY?: number;
  minScale?: number;
  maxScale?: number;
}): ViewportTransform {
  const {
    nodeX,
    nodeY,
    nodeWidth,
    nodeHeight,
    viewportWidth,
    viewportHeight,
    bottomInset = 0,
    paddingX = 52,
    paddingY = 64,
    minScale = 0.85,
    maxScale = 1.22,
  } = params;

  const usableWidth = Math.max(120, viewportWidth - paddingX * 2);
  const usableHeight = Math.max(120, viewportHeight - paddingY * 2 - bottomInset);

  const fitWidthScale = usableWidth / Math.max(1, nodeWidth * 1.18);
  const fitHeightScale = usableHeight / Math.max(1, nodeHeight * 2.2);
  const scale = clampScale(Math.min(fitWidthScale, fitHeightScale), minScale, maxScale);

  return computeCenterOnNodeTransform({
    nodeX,
    nodeY,
    nodeWidth,
    nodeHeight,
    viewportWidth,
    viewportHeight,
    scale,
    bottomInset,
  });
}
