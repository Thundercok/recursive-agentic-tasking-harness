import type { GraphBounds, PositionedNode, WorkNode } from './workGraph';
import { isSettledStatus } from './workGraph';

export interface ViewportTransform {
  x: number;
  y: number;
  scale: number;
}

export type CanvasViewMode = 'all' | 'frontier';

export interface FrontierFilterResult {
  nodes: WorkNode[];
  hiddenSettledCount: number;
  totalCount: number;
}

/**
 * Pure 0-token frontier filter for large multi-week graphs.
 * Keeps all unsettled active work (`needs_you`, `red`, `running`, `queued`, `pinned`),
 * their 1-hop immediate settled parents (for causal lineage context), plus any
 * currently selected/inspected node. Falls back to latest leaf nodes when a repo
 * has only settled work so the canvas is never empty.
 */
export function filterRepoNodesForView(
  nodes: readonly WorkNode[],
  mode: CanvasViewMode,
  pinnedVisibleIds: readonly string[] = []
): FrontierFilterResult {
  if (mode === 'all' || nodes.length === 0) {
    return {
      nodes: [...nodes],
      hiddenSettledCount: 0,
      totalCount: nodes.length,
    };
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const keepIds = new Set<string>();

  for (const id of pinnedVisibleIds) {
    if (byId.has(id)) keepIds.add(id);
  }

  const unsettled = nodes.filter((n) => !isSettledStatus(n.status));
  for (const n of unsettled) {
    keepIds.add(n.id);
    // Keep immediate 1-hop parents so the frontier still shows where active work branched from
    for (const pid of n.parentIds) {
      if (byId.has(pid)) keepIds.add(pid);
    }
  }

  // If every node in the repo is already settled, keep the terminal leaves (most recent frontier)
  if (keepIds.size === 0) {
    const referencedAsParent = new Set<string>();
    for (const n of nodes) {
      for (const pid of n.parentIds) {
        if (byId.has(pid)) referencedAsParent.add(pid);
      }
    }
    const leaves = nodes.filter((n) => !referencedAsParent.has(n.id));
    const fallback = leaves.length > 0 ? leaves : nodes.slice(-2);
    for (const n of fallback) {
      keepIds.add(n.id);
    }
  }

  const kept = nodes.filter((n) => keepIds.has(n.id)).map((n) => ({
    ...n,
    parentIds: n.parentIds.filter((pid) => keepIds.has(pid)),
  }));

  return {
    nodes: kept,
    hiddenSettledCount: Math.max(0, nodes.length - kept.length),
    totalCount: nodes.length,
  };
}

export interface WaitingQueueItem {
  repoId: string;
  node: WorkNode;
}

export interface TriageQueuePosition {
  items: WaitingQueueItem[];
  currentIndex: number;
  current: WaitingQueueItem | null;
  prev: WaitingQueueItem | null;
  next: WaitingQueueItem | null;
}

/**
 * Computes deterministic cross-repo triage ordering and Prev/Next pointers
 * around the currently inspected or active waiting item.
 */
export function resolveTriageQueue(
  waitingItems: readonly WaitingQueueItem[],
  currentNodeId: string | null,
  preferredRepoId?: string | null
): TriageQueuePosition {
  if (waitingItems.length === 0) {
    return {
      items: [],
      currentIndex: -1,
      current: null,
      prev: null,
      next: null,
    };
  }

  const items = [...waitingItems];
  let idx = currentNodeId ? items.findIndex((item) => item.node.id === currentNodeId) : -1;
  if (idx === -1 && preferredRepoId) {
    idx = items.findIndex((item) => item.repoId === preferredRepoId);
  }
  if (idx === -1) idx = 0;

  return {
    items,
    currentIndex: idx,
    current: items[idx] ?? null,
    prev: items.length > 1 ? items[(idx - 1 + items.length) % items.length] : null,
    next: items.length > 1 ? items[(idx + 1) % items.length] : null,
  };
}

/**
 * Picks the next waiting item after resolving `resolvedNodeId` so the user
 * flows straight through all blocked decisions across repos.
 */
export function pickNextAfterResolve(
  waitingItems: readonly WaitingQueueItem[],
  resolvedNodeId: string
): WaitingQueueItem | null {
  const remaining = waitingItems.filter((item) => item.node.id !== resolvedNodeId);
  if (remaining.length === 0) return null;
  const oldIdx = waitingItems.findIndex((item) => item.node.id === resolvedNodeId);
  if (oldIdx < 0) return remaining[0];
  // Prefer the item that was right after the resolved one, wrapping cleanly to index 0
  return remaining[oldIdx % remaining.length] ?? remaining[0];
}

export interface MinimapNodeRect {
  id: string;
  status: WorkNode['status'];
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MinimapViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MinimapModel {
  width: number;
  height: number;
  worldMinX: number;
  worldMinY: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  nodes: MinimapNodeRect[];
  viewport: MinimapViewportRect;
}

/**
 * Pure geometry model for the 2D canvas minimap.
 * Projects world-space nodes and the current screen viewport into a fixed
 * minimap box (`width` x `height`) with uniform aspect ratio.
 */
export function computeMinimapModel(params: {
  nodes: readonly PositionedNode[];
  bounds: GraphBounds;
  transform: ViewportTransform;
  viewportWidth: number;
  viewportHeight: number;
  mapWidth?: number;
  mapHeight?: number;
  padding?: number;
}): MinimapModel {
  const mapWidth = params.mapWidth ?? 188;
  const mapHeight = params.mapHeight ?? 112;
  const padding = params.padding ?? 10;

  const vpW = Math.max(1, params.viewportWidth);
  const vpH = Math.max(1, params.viewportHeight);
  const safeScale = Math.max(0.05, params.transform.scale);

  // Visible world rectangle
  const visLeft = -params.transform.x / safeScale;
  const visTop = -params.transform.y / safeScale;
  const visRight = visLeft + vpW / safeScale;
  const visBottom = visTop + vpH / safeScale;

  const graphMinX = params.nodes.length > 0 ? params.bounds.minX : visLeft;
  const graphMinY = params.nodes.length > 0 ? params.bounds.minY : visTop;
  const graphMaxX = params.nodes.length > 0 ? params.bounds.maxX : visRight;
  const graphMaxY = params.nodes.length > 0 ? params.bounds.maxY : visBottom;

  // Include both the full graph and current viewport (lightly padded) so the viewport box stays visible
  const worldPad = 80;
  const worldMinX = Math.min(graphMinX - worldPad, visLeft);
  const worldMinY = Math.min(graphMinY - worldPad, visTop);
  const worldMaxX = Math.max(graphMaxX + worldPad, visRight);
  const worldMaxY = Math.max(graphMaxY + worldPad, visBottom);

  const worldW = Math.max(1, worldMaxX - worldMinX);
  const worldH = Math.max(1, worldMaxY - worldMinY);

  const innerW = Math.max(1, mapWidth - padding * 2);
  const innerH = Math.max(1, mapHeight - padding * 2);
  const scale = Math.min(innerW / worldW, innerH / worldH);

  const offsetX = padding + (innerW - worldW * scale) / 2;
  const offsetY = padding + (innerH - worldH * scale) / 2;

  const projectX = (wx: number) => offsetX + (wx - worldMinX) * scale;
  const projectY = (wy: number) => offsetY + (wy - worldMinY) * scale;

  const nodes: MinimapNodeRect[] = params.nodes.map((p) => ({
    id: p.node.id,
    status: p.node.status,
    x: projectX(p.x),
    y: projectY(p.y),
    width: Math.max(6, p.width * scale),
    height: Math.max(3.5, p.height * scale),
  }));

  const viewport: MinimapViewportRect = {
    x: projectX(visLeft),
    y: projectY(visTop),
    width: Math.max(12, (visRight - visLeft) * scale),
    height: Math.max(8, (visBottom - visTop) * scale),
  };

  return {
    width: mapWidth,
    height: mapHeight,
    worldMinX,
    worldMinY,
    scale,
    offsetX,
    offsetY,
    nodes,
    viewport,
  };
}

/**
 * Converts a pointer position inside the minimap into a canvas pan transform
 * that centers the viewport on that world coordinate.
 */
export function minimapPointToTransform(params: {
  mapX: number;
  mapY: number;
  model: MinimapModel;
  currentScale: number;
  viewportWidth: number;
  viewportHeight: number;
}): ViewportTransform {
  const worldX = params.model.worldMinX + (params.mapX - params.model.offsetX) / params.model.scale;
  const worldY = params.model.worldMinY + (params.mapY - params.model.offsetY) / params.model.scale;
  return {
    scale: params.currentScale,
    x: Math.round(params.viewportWidth / 2 - worldX * params.currentScale),
    y: Math.round(params.viewportHeight / 2 - worldY * params.currentScale),
  };
}
