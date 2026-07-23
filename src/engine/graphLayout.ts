import type { TreeData, TreeNode } from './treeView';

export const GRAPH_NODE_WIDTH = 232;
export const GRAPH_NODE_HEIGHT = 90;
export const GRAPH_COL_GAP = 52;
export const GRAPH_ROW_GAP = 20;
export const GRAPH_GROUP_PAD_X = 14;
export const GRAPH_GROUP_PAD_TOP = 30;
export const GRAPH_GROUP_PAD_BOTTOM = 14;

export type GraphEdgeKind = 'plan' | 'dependency' | 'hierarchy';
export type GraphFilterMode = 'all' | 'active' | 'failed' | 'done' | 'critical';

export interface GraphNodeLayout {
  id: string;
  node: TreeNode;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  row: number;
  isRoot: boolean;
  isGroup: boolean;
  isCriticalPath: boolean;
  inDegree: number;
  outDegree: number;
  upstreamIds: string[];
  downstreamIds: string[];
}

export interface GraphEdgeLayout {
  id: string;
  from: string;
  to: string;
  kind: GraphEdgeKind;
  status: string;
  isCriticalPath: boolean;
  path: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface GraphGroupFrame {
  id: string;
  label: string;
  status: string;
  x: number;
  y: number;
  width: number;
  height: number;
  childIds: string[];
  doneCount: number;
}

export interface GraphBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface GraphMetrics {
  totalNodes: number;
  leafCount: number;
  doneCount: number;
  runningCount: number;
  failedCount: number;
  needsYouCount: number;
  waitingCount: number;
  skippedCount: number;
  maxLayer: number;
  criticalPathIds: string[];
  criticalPathSeconds: number;
  totalSeconds: number;
  totalTokens: number;
  totalCostUsd: number;
}

export interface GraphLayout {
  nodes: GraphNodeLayout[];
  nodeMap: Record<string, GraphNodeLayout>;
  edges: GraphEdgeLayout[];
  groups: GraphGroupFrame[];
  bounds: GraphBounds;
  metrics: GraphMetrics;
}

export interface ViewportTransform {
  x: number;
  y: number;
  scale: number;
}

function nodeWeight(node: TreeNode): number {
  if (typeof node.seconds === 'number' && node.seconds > 0) return node.seconds;
  if (typeof node.tokens === 'number' && node.tokens > 0) return Math.max(1, node.tokens / 2500);
  if (node.status === 'running') return 12;
  if (node.status === 'failed' || node.status === 'needs_you') return 8;
  return 1;
}

function buildCubicPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(44, Math.abs(x2 - x1) * 0.48);
  const cx1 = x1 + dx;
  const cx2 = x2 - dx;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${y1.toFixed(1)}, ${cx2.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

/**
 * Deterministic layered DAG layout engine for RAT /tree topologies and execution graphs.
 * Computes topological layers from `depends_on` + parent hierarchy, eliminates overlaps,
 * calculates group bounding frames, and solves the longest weighted critical path.
 */
export function computeGraphLayout(tree: TreeData): GraphLayout {
  const allRaw: TreeNode[] = [tree.root, ...tree.nodes];
  const groupNodes = new Map<string, TreeNode>();
  const renderable: TreeNode[] = [];
  const rawById = new Map<string, TreeNode>();

  for (const n of allRaw) {
    rawById.set(n.id, n);
  }

  for (const n of allRaw) {
    const hasChildren = tree.nodes.some((c) => c.parent === n.id);
    if (n.group && hasChildren) {
      groupNodes.set(n.id, n);
    } else {
      renderable.push(n);
    }
  }

  const renderIds = new Set(renderable.map((n) => n.id));
  const rawEdges: Array<{ from: string; to: string; kind: GraphEdgeKind }> = [];
  const edgeDedup = new Set<string>();

  const pushEdge = (from: string, to: string, kind: GraphEdgeKind) => {
    if (from === to) return;
    if (!renderIds.has(from) || !renderIds.has(to)) return;
    const key = `${from}->${to}`;
    if (edgeDedup.has(key)) return;
    edgeDedup.add(key);
    rawEdges.push({ from, to, kind });
  };

  // Resolve group dependencies: if node B depends on group G, expand to G's terminal children.
  const groupChildren = new Map<string, TreeNode[]>();
  for (const [gid] of groupNodes) {
    groupChildren.set(
      gid,
      renderable.filter((n) => n.parent === gid)
    );
  }

  const resolveDepTargets = (depId: string): string[] => {
    if (renderIds.has(depId)) return [depId];
    if (groupNodes.has(depId)) {
      const kids = groupChildren.get(depId) ?? [];
      if (kids.length === 0) return [];
      const kidIds = new Set(kids.map((k) => k.id));
      const hasInternalOut = new Set<string>();
      for (const k of kids) {
        for (const d of k.depends_on ?? []) {
          if (kidIds.has(d)) hasInternalOut.add(d);
        }
      }
      const sinks = kids.filter((k) => !hasInternalOut.has(k.id)).map((k) => k.id);
      return sinks.length > 0 ? sinks : [kids[kids.length - 1].id];
    }
    return [];
  };

  for (const n of renderable) {
    if (n.id === tree.root.id) continue;
    const ownDeps = n.depends_on ?? [];
    const parentDeps = n.parent && groupNodes.has(n.parent) ? (groupNodes.get(n.parent)?.depends_on ?? []) : [];
    const combinedDeps = ownDeps.length > 0 ? ownDeps : parentDeps;

    let connected = false;
    for (const dep of combinedDeps) {
      for (const resolved of resolveDepTargets(dep)) {
        if (resolved !== n.id) {
          pushEdge(resolved, n.id, 'dependency');
          connected = true;
        }
      }
    }

    if (!connected) {
      if (n.parent && renderIds.has(n.parent)) {
        pushEdge(n.parent, n.id, 'hierarchy');
      } else if (renderIds.has(tree.root.id)) {
        pushEdge(tree.root.id, n.id, 'plan');
      }
    }
  }

  const upstreamMap = new Map<string, string[]>();
  const downstreamMap = new Map<string, string[]>();
  for (const n of renderable) {
    upstreamMap.set(n.id, []);
    downstreamMap.set(n.id, []);
  }
  for (const e of rawEdges) {
    upstreamMap.get(e.to)?.push(e.from);
    downstreamMap.get(e.from)?.push(e.to);
  }

  // Topological longest-path layering with cycle guard
  const layerMap = new Map<string, number>();
  const visiting = new Set<string>();

  const computeLayer = (id: string): number => {
    const cached = layerMap.get(id);
    if (cached !== undefined) return cached;
    if (id === tree.root.id) {
      layerMap.set(id, 0);
      return 0;
    }
    if (visiting.has(id)) return 1;
    visiting.add(id);
    const ups = upstreamMap.get(id) ?? [];
    let best = 1;
    for (const u of ups) {
      best = Math.max(best, computeLayer(u) + 1);
    }
    visiting.delete(id);
    layerMap.set(id, best);
    return best;
  };

  for (const n of renderable) {
    computeLayer(n.id);
  }

  // Group nodes into columns by layer, keeping sibling parent clusters contiguous
  const byLayer = new Map<number, TreeNode[]>();
  let maxLayer = 0;
  for (const n of renderable) {
    const layer = layerMap.get(n.id) ?? 0;
    maxLayer = Math.max(maxLayer, layer);
    const bucket = byLayer.get(layer) ?? [];
    bucket.push(n);
    byLayer.set(layer, bucket);
  }

  const parentOrder = new Map<string, number>();
  let pOrderCounter = 0;
  for (const n of allRaw) {
    const pKey = n.parent || '__top__';
    if (!parentOrder.has(pKey)) {
      parentOrder.set(pKey, pOrderCounter++);
    }
  }

  const rowIndex = new Map<string, number>();
  for (let l = 0; l <= maxLayer; l++) {
    const bucket = byLayer.get(l) ?? [];
    bucket.sort((a, b) => {
      const pa = parentOrder.get(a.parent || '__top__') ?? 999;
      const pb = parentOrder.get(b.parent || '__top__') ?? 999;
      if (pa !== pb) return pa - pb;
      const upA = upstreamMap.get(a.id) ?? [];
      const upB = upstreamMap.get(b.id) ?? [];
      const avgA =
        upA.length > 0
          ? upA.reduce((acc, id) => acc + (rowIndex.get(id) ?? 0), 0) / upA.length
          : 0;
      const avgB =
        upB.length > 0
          ? upB.reduce((acc, id) => acc + (rowIndex.get(id) ?? 0), 0) / upB.length
          : 0;
      if (avgA !== avgB) return avgA - avgB;
      return a.id.localeCompare(b.id);
    });
    bucket.forEach((n, idx) => rowIndex.set(n.id, idx));
    byLayer.set(l, bucket);
  }

  // Assign coordinates, centering shorter columns vertically around the tallest column
  const maxColHeight = Math.max(
    1,
    ...Array.from(byLayer.values()).map((bucket) => {
      if (bucket.length === 0) return 0;
      let extraGroupGaps = 0;
      for (let i = 1; i < bucket.length; i++) {
        if ((bucket[i].parent || '') !== (bucket[i - 1].parent || '')) {
          extraGroupGaps += 48;
        }
      }
      return bucket.length * GRAPH_NODE_HEIGHT + (bucket.length - 1) * GRAPH_ROW_GAP + extraGroupGaps;
    })
  );

  // Critical path DP (longest weighted path from root to any sink)
  const dpWeight = new Map<string, number>();
  const dpPrev = new Map<string, string | null>();
  const layersSorted = [...renderable].sort(
    (a, b) => (layerMap.get(a.id) ?? 0) - (layerMap.get(b.id) ?? 0)
  );

  for (const n of layersSorted) {
    const w = nodeWeight(n);
    const ups = upstreamMap.get(n.id) ?? [];
    if (ups.length === 0) {
      dpWeight.set(n.id, w);
      dpPrev.set(n.id, null);
    } else {
      let bestPrev: string | null = null;
      let bestPrevScore = -1;
      for (const u of ups) {
        const s = dpWeight.get(u) ?? 0;
        if (s > bestPrevScore) {
          bestPrevScore = s;
          bestPrev = u;
        }
      }
      dpWeight.set(n.id, bestPrevScore + w);
      dpPrev.set(n.id, bestPrev);
    }
  }

  let endNodeId: string | null = null;
  let maxScore = -1;
  for (const n of renderable) {
    const s = dpWeight.get(n.id) ?? 0;
    if (s > maxScore) {
      maxScore = s;
      endNodeId = n.id;
    }
  }

  const criticalPathIds: string[] = [];
  const criticalSet = new Set<string>();
  const criticalEdgeKeys = new Set<string>();
  let cursor = endNodeId;
  const guard = new Set<string>();
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    criticalPathIds.unshift(cursor);
    criticalSet.add(cursor);
    const prev = dpPrev.get(cursor) ?? null;
    if (prev) criticalEdgeKeys.add(`${prev}->${cursor}`);
    cursor = prev;
  }

  const nodeLayouts: GraphNodeLayout[] = [];
  const nodeMap: Record<string, GraphNodeLayout> = {};

  for (let l = 0; l <= maxLayer; l++) {
    const bucket = byLayer.get(l) ?? [];
    if (bucket.length === 0) continue;

    let colHeight = 0;
    const offsets: number[] = [];
    for (let i = 0; i < bucket.length; i++) {
      if (i > 0) {
        const parentChanged = (bucket[i].parent || '') !== (bucket[i - 1].parent || '');
        colHeight += GRAPH_ROW_GAP + (parentChanged ? 48 : 0);
      }
      offsets.push(colHeight);
      colHeight += GRAPH_NODE_HEIGHT;
    }

    const startY = Math.round((maxColHeight - colHeight) / 2) + 48;
    const x = 48 + l * (GRAPH_NODE_WIDTH + GRAPH_COL_GAP);

    bucket.forEach((n, idx) => {
      const y = startY + offsets[idx];
      const ups = upstreamMap.get(n.id) ?? [];
      const downs = downstreamMap.get(n.id) ?? [];
      const layout: GraphNodeLayout = {
        id: n.id,
        node: n,
        x,
        y,
        width: GRAPH_NODE_WIDTH,
        height: GRAPH_NODE_HEIGHT,
        layer: l,
        row: idx,
        isRoot: n.id === tree.root.id,
        isGroup: Boolean(n.group),
        isCriticalPath: criticalSet.has(n.id),
        inDegree: ups.length,
        outDegree: downs.length,
        upstreamIds: ups,
        downstreamIds: downs,
      };
      nodeLayouts.push(layout);
      nodeMap[n.id] = layout;
    });
  }

  // Build bounding frames for logical groups
  const groups: GraphGroupFrame[] = [];
  for (const [gid, gNode] of groupNodes) {
    const children = (groupChildren.get(gid) ?? [])
      .map((c) => nodeMap[c.id])
      .filter((x): x is GraphNodeLayout => Boolean(x));
    if (children.length === 0) continue;
    const minX = Math.min(...children.map((c) => c.x)) - GRAPH_GROUP_PAD_X;
    const minY = Math.min(...children.map((c) => c.y)) - GRAPH_GROUP_PAD_TOP;
    const maxX = Math.max(...children.map((c) => c.x + c.width)) + GRAPH_GROUP_PAD_X;
    const maxY = Math.max(...children.map((c) => c.y + c.height)) + GRAPH_GROUP_PAD_BOTTOM;
    groups.push({
      id: gid,
      label: gNode.goal.split('\n')[0],
      status: gNode.status,
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      childIds: children.map((c) => c.id),
      doneCount: children.filter((c) => c.node.status === 'done').length,
    });
  }

  // Build cubic Bézier edges connecting output port (right-center) to input port (left-center)
  const edges: GraphEdgeLayout[] = [];
  for (const e of rawEdges) {
    const src = nodeMap[e.from];
    const dst = nodeMap[e.to];
    if (!src || !dst) continue;
    const x1 = src.x + src.width;
    const y1 = src.y + src.height / 2;
    const x2 = dst.x;
    const y2 = dst.y + dst.height / 2;
    const edgeStatus =
      dst.node.status === 'running'
        ? 'running'
        : dst.node.status === 'failed' || src.node.status === 'failed'
          ? 'failed'
          : src.node.status === 'done' && dst.node.status === 'done'
            ? 'done'
            : dst.node.status === 'skipped'
              ? 'skipped'
              : 'waiting';
    edges.push({
      id: `${e.from}->${e.to}`,
      from: e.from,
      to: e.to,
      kind: e.kind,
      status: edgeStatus,
      isCriticalPath: criticalEdgeKeys.has(`${e.from}->${e.to}`),
      path: buildCubicPath(x1, y1, x2, y2),
      x1,
      y1,
      x2,
      y2,
    });
  }

  // Compute overall bounds
  const xs = [
    ...nodeLayouts.map((n) => n.x),
    ...groups.map((g) => g.x),
  ];
  const ys = [
    ...nodeLayouts.map((n) => n.y),
    ...groups.map((g) => g.y),
  ];
  const maxXs = [
    ...nodeLayouts.map((n) => n.x + n.width),
    ...groups.map((g) => g.x + g.width),
  ];
  const maxYs = [
    ...nodeLayouts.map((n) => n.y + n.height),
    ...groups.map((g) => g.y + g.height),
  ];

  const minX = xs.length ? Math.min(...xs) - 32 : 0;
  const minY = ys.length ? Math.min(...ys) - 32 : 0;
  const maxX = maxXs.length ? Math.max(...maxXs) + 32 : 640;
  const maxY = maxYs.length ? Math.max(...maxYs) + 32 : 360;

  // Metrics
  const leaves = tree.nodes.filter((n) => !n.group);
  const criticalPathSeconds = criticalPathIds.reduce(
    (sum, id) => sum + (rawById.get(id)?.seconds ?? 0),
    0
  );
  const totalSeconds = renderable.reduce((sum, n) => sum + (n.seconds ?? 0), 0);
  const totalTokens =
    tree.budget.spent_tokens || renderable.reduce((sum, n) => sum + (n.tokens ?? 0), 0);
  const totalCostUsd =
    tree.budget.spent_usd || renderable.reduce((sum, n) => sum + (n.cost_usd ?? 0), 0);

  return {
    nodes: nodeLayouts,
    nodeMap,
    edges,
    groups,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    },
    metrics: {
      totalNodes: nodeLayouts.length,
      leafCount: leaves.length,
      doneCount: leaves.filter((n) => n.status === 'done').length,
      runningCount: renderable.filter((n) => n.status === 'running').length,
      failedCount: renderable.filter((n) => n.status === 'failed').length,
      needsYouCount: renderable.filter((n) => n.status === 'needs_you').length,
      waitingCount: renderable.filter((n) => n.status === 'waiting').length,
      skippedCount: renderable.filter((n) => n.status === 'skipped').length,
      maxLayer,
      criticalPathIds,
      criticalPathSeconds: Number(criticalPathSeconds.toFixed(1)),
      totalSeconds: Number(totalSeconds.toFixed(1)),
      totalTokens,
      totalCostUsd: Number(totalCostUsd.toFixed(4)),
    },
  };
}

/**
 * Fits graph bounds cleanly inside a viewport rectangle with comfortable margin.
 */
export function computeFitViewport(
  bounds: GraphBounds,
  viewportWidth: number,
  viewportHeight: number,
  padding = 28
): ViewportTransform {
  const safeW = Math.max(200, viewportWidth - padding * 2);
  const safeH = Math.max(160, viewportHeight - padding * 2);
  const scaleX = safeW / Math.max(1, bounds.width);
  const scaleY = safeH / Math.max(1, bounds.height);
  const minScale = 0.24;
  const scale = Math.max(minScale, Math.min(1.08, Math.min(scaleX, scaleY)));
  const scaledW = bounds.width * scale;
  const scaledH = bounds.height * scale;
  const x =
    scaledW > viewportWidth - padding
      ? Math.round(padding - bounds.minX * scale)
      : Math.round((viewportWidth - scaledW) / 2 - bounds.minX * scale);
  const y = Math.round((viewportHeight - scaledH) / 2 - bounds.minY * scale);
  return { x, y, scale: Number(scale.toFixed(3)) };
}

/**
 * Evaluates whether a node matches the active filter tab and text query.
 */
export function matchesGraphFilter(
  layoutNode: GraphNodeLayout,
  filter: GraphFilterMode,
  query: string
): boolean {
  const st = layoutNode.node.status;
  if (filter === 'active' && st !== 'running' && st !== 'needs_you') return false;
  if (filter === 'failed' && st !== 'failed') return false;
  if (filter === 'done' && st !== 'done') return false;
  if (filter === 'critical' && !layoutNode.isCriticalPath) return false;

  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    layoutNode.id,
    layoutNode.node.goal,
    layoutNode.node.lane || '',
    layoutNode.node.model || '',
    layoutNode.node.result || '',
    ...(layoutNode.node.changed_files ?? []),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}
