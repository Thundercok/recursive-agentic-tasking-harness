import type { WorkNode } from './workGraph';

export interface CapabilityCommit {
  hash: string;
  when: string;
  subject: string;
}

export interface CapabilityChatRef {
  id: string;
  title: string;
  archived: boolean;
  status: 'done' | 'failed' | 'needs_you';
}

export interface CapabilityNode {
  id: string;
  label: string;
  files: string[];
  fileCount: number;
  commits: CapabilityCommit[];
  chats: CapabilityChatRef[];
}

export interface CapabilityEdge {
  from: string;
  to: string;
  weight: number;
}

export interface CapabilityGraphPayload {
  available: boolean;
  source: 'live' | 'fallback';
  project: string;
  head: string;
  reason?: string;
  nodes: CapabilityNode[];
  edges: CapabilityEdge[];
}

export interface PositionedCapabilityNode {
  node: CapabilityNode;
  col: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedCapabilityEdge {
  id: string;
  from: string;
  to: string;
  weight: number;
  path: string;
  midX: number;
  midY: number;
  strokeWidth: number;
  isBackEdge: boolean;
}

export interface CapabilityGraphLayout {
  nodes: PositionedCapabilityNode[];
  edges: PositionedCapabilityEdge[];
  width: number;
  height: number;
  maxWeight: number;
  connectedByNodeId: Record<string, ReadonlySet<string>>;
  edgeIdsByNodeId: Record<string, ReadonlySet<string>>;
}

export const CAP_NODE_WIDTH = 166;
export const CAP_NODE_HEIGHT = 54;
const CAP_COL_GAP = 18;
const CAP_ROW_GAP = 48;
const CAP_PAD_X = 44;
const CAP_PAD_Y = 20;
const MAX_NODES_PER_ROW = 3;

function cubicPoint(
  t: number,
  x0: number,
  y0: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x3: number,
  y3: number
): { x: number; y: number } {
  const u = 1 - t;
  const x = u * u * u * x0 + 3 * u * u * t * cx1 + 3 * u * t * t * cx2 + t * t * t * x3;
  const y = u * u * u * y0 + 3 * u * u * t * cy1 + 3 * u * t * t * cy2 + t * t * t * y3;
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Pure deterministic top-to-bottom layered DAG layout sized to fit cleanly inside the right pane
 * with zero overlapping nodes, gutter-routed skip-layer edges, and O(1) hover adjacency sets.
 */
export function computeCapabilityLayout(
  nodes: readonly CapabilityNode[],
  edges: readonly CapabilityEdge[]
): CapabilityGraphLayout {
  if (nodes.length === 0) {
    return {
      nodes: [],
      edges: [],
      width: 320,
      height: 160,
      maxWeight: 1,
      connectedByNodeId: {},
      edgeIdsByNodeId: {},
    };
  }

  const nodeById = new Map<string, CapabilityNode>();
  for (const n of nodes) nodeById.set(n.id, n);

  const validEdges = edges.filter(
    (e) => e.from !== e.to && nodeById.has(e.from) && nodeById.has(e.to)
  );

  const inWeight = new Map<string, number>();
  const outWeight = new Map<string, number>();
  for (const n of nodes) {
    inWeight.set(n.id, 0);
    outWeight.set(n.id, 0);
  }
  for (const e of validEdges) {
    outWeight.set(e.from, (outWeight.get(e.from) ?? 0) + e.weight);
    inWeight.set(e.to, (inWeight.get(e.to) ?? 0) + e.weight);
  }

  // Build acyclic forward edge subset for clean layered row assignment:
  // Sort edges by weight desc so dominant architectural dependencies win direction.
  const forwardAdj = new Map<string, string[]>();
  for (const n of nodes) forwardAdj.set(n.id, []);

  const canReach = (start: string, target: string): boolean => {
    const stack = [start];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === target) return true;
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const nxt of forwardAdj.get(cur) ?? []) {
        if (!visited.has(nxt)) stack.push(nxt);
      }
    }
    return false;
  };

  const backEdgeKeys = new Set<string>();
  const sortedEdges = [...validEdges].sort(
    (a, b) => b.weight - a.weight || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)
  );

  for (const e of sortedEdges) {
    if (canReach(e.to, e.from)) {
      backEdgeKeys.add(`${e.from}->${e.to}`);
    } else {
      forwardAdj.get(e.from)!.push(e.to);
    }
  }

  // Longest-path layer assignment (orchestrators on top row 0 -> shared foundations at bottom)
  const layerById = new Map<string, number>();
  for (const n of nodes) layerById.set(n.id, 0);

  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const e of sortedEdges) {
      if (backEdgeKeys.has(`${e.from}->${e.to}`)) continue;
      const srcLayer = layerById.get(e.from) ?? 0;
      const dstLayer = layerById.get(e.to) ?? 0;
      if (dstLayer <= srcLayer) {
        layerById.set(e.to, srcLayer + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Group into rows & wrap wide rows (> MAX_NODES_PER_ROW) cleanly so graph never overflows horizontally
  const layerBuckets = new Map<number, CapabilityNode[]>();
  for (const n of nodes) {
    const layer = layerById.get(n.id) ?? 0;
    const bucket = layerBuckets.get(layer) ?? [];
    bucket.push(n);
    layerBuckets.set(layer, bucket);
  }

  const rawLayers = Array.from(layerBuckets.keys()).sort((a, b) => a - b);
  const rows: CapabilityNode[][] = [];
  for (const l of rawLayers) {
    const list = layerBuckets.get(l)!;
    list.sort((a, b) => {
      const degA = (inWeight.get(a.id) ?? 0) + (outWeight.get(a.id) ?? 0);
      const degB = (inWeight.get(b.id) ?? 0) + (outWeight.get(b.id) ?? 0);
      if (degB !== degA) return degB - degA;
      return a.label.localeCompare(b.label);
    });
    for (let i = 0; i < list.length; i += MAX_NODES_PER_ROW) {
      rows.push(list.slice(i, i + MAX_NODES_PER_ROW));
    }
  }

  const maxCols = Math.max(1, ...rows.map((r) => r.length));
  const contentWidth =
    maxCols * CAP_NODE_WIDTH + Math.max(0, maxCols - 1) * CAP_COL_GAP;
  const totalWidth = CAP_PAD_X * 2 + contentWidth;
  const totalHeight =
    CAP_PAD_Y * 2 + rows.length * CAP_NODE_HEIGHT + Math.max(0, rows.length - 1) * CAP_ROW_GAP;

  const positionedNodes: PositionedCapabilityNode[] = [];
  const posById = new Map<string, PositionedCapabilityNode>();

  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const rowList = rows[rowIdx];
    const rowWidth =
      rowList.length * CAP_NODE_WIDTH + Math.max(0, rowList.length - 1) * CAP_COL_GAP;
    const startX = Math.round((totalWidth - rowWidth) / 2);
    const y = CAP_PAD_Y + rowIdx * (CAP_NODE_HEIGHT + CAP_ROW_GAP);

    for (let colIdx = 0; colIdx < rowList.length; colIdx++) {
      const x = startX + colIdx * (CAP_NODE_WIDTH + CAP_COL_GAP);
      const positioned: PositionedCapabilityNode = {
        node: rowList[colIdx],
        col: colIdx,
        row: rowIdx,
        x,
        y,
        width: CAP_NODE_WIDTH,
        height: CAP_NODE_HEIGHT,
      };
      positionedNodes.push(positioned);
      posById.set(positioned.node.id, positioned);
    }
  }

  const maxWeight = Math.max(1, ...validEdges.map((e) => e.weight));
  const connectedSets = new Map<string, Set<string>>();
  const edgeIdSets = new Map<string, Set<string>>();
  for (const n of nodes) {
    connectedSets.set(n.id, new Set([n.id]));
    edgeIdSets.set(n.id, new Set());
  }

  // Track gutter lanes for skip-layer edges so parallel bypass arcs separate cleanly
  let leftLaneIdx = 0;
  let rightLaneIdx = 0;

  // Check if a straight vertical band between src and dst intersects any intermediate row node
  const crossesIntermediateNode = (
    src: PositionedCapabilityNode,
    dst: PositionedCapabilityNode
  ): boolean => {
    const minRow = Math.min(src.row, dst.row);
    const maxRow = Math.max(src.row, dst.row);
    if (maxRow - minRow <= 1) return false;
    const x1 = src.x + src.width / 2;
    const x2 = dst.x + dst.width / 2;
    for (const p of positionedNodes) {
      if (p.row <= minRow || p.row >= maxRow) continue;
      const frac = (p.row - src.row) / (dst.row - src.row);
      const approxX = x1 + (x2 - x1) * frac;
      if (approxX >= p.x - 10 && approxX <= p.x + p.width + 10) {
        return true;
      }
    }
    return false;
  };

  const positionedEdges: PositionedCapabilityEdge[] = [];

  for (const e of validEdges) {
    const src = posById.get(e.from)!;
    const dst = posById.get(e.to)!;
    const edgeId = `cap-edge:${e.from}->${e.to}`;
    const isBackEdge = dst.row < src.row;
    const isSameRow = dst.row === src.row;
    const ratio = maxWeight > 1 ? (e.weight - 1) / (maxWeight - 1) : 0.4;
    const strokeWidth = Number((1.2 + ratio * 1.4).toFixed(2));

    let path: string;
    let mid: { x: number; y: number };

    if (isSameRow) {
      const leftToRight = src.x < dst.x;
      const x1 = leftToRight ? src.x + src.width : src.x;
      const y1 = src.y + src.height / 2;
      const x2 = leftToRight ? dst.x - 3 : dst.x + dst.width + 3;
      const y2 = dst.y + dst.height / 2;
      const cx1 = Math.round((x1 + x2) / 2);
      const cy1 = y1 - 14;
      path = `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx1} ${cy1}, ${x2} ${y2}`;
      mid = cubicPoint(0.5, x1, y1, cx1, cy1, cx1, cy1, x2, y2);
    } else if (isBackEdge) {
      const useLeft = src.x + src.width / 2 <= totalWidth / 2;
      const gutterX = useLeft ? 12 + (leftLaneIdx++ % 2) * 8 : totalWidth - 12 - (rightLaneIdx++ % 2) * 8;
      const x1 = useLeft ? src.x : src.x + src.width;
      const y1 = src.y + src.height / 2;
      const x2 = useLeft ? dst.x - 3 : dst.x + dst.width + 3;
      const y2 = dst.y + dst.height / 2;
      path = `M ${x1} ${y1} C ${gutterX} ${y1}, ${gutterX} ${y2}, ${x2} ${y2}`;
      mid = cubicPoint(0.5, x1, y1, gutterX, y1, gutterX, y2, x2, y2);
    } else if (crossesIntermediateNode(src, dst)) {
      // Find all intermediate nodes whose vertical band lies between src and dst
      const minRow = Math.min(src.row, dst.row);
      const maxRow = Math.max(src.row, dst.row);
      const midNodes = positionedNodes.filter((p) => p.row > minRow && p.row < maxRow);

      // Check if an inner corridor beside the directly-blocking node is open (e.g. center column skipping a single centered node)
      const srcCenter = src.x + src.width / 2;
      const dstCenter = dst.x + dst.width / 2;
      const directBlockers = midNodes.filter((p) => {
        const frac = (p.row - src.row) / (dst.row - src.row);
        const approxX = srcCenter + (dstCenter - srcCenter) * frac;
        return approxX >= p.x - 10 && approxX <= p.x + p.width + 10;
      });
      const minBlockerX = directBlockers.reduce((acc, p) => Math.min(acc, p.x), Infinity);
      const maxBlockerRight = directBlockers.reduce((acc, p) => Math.max(acc, p.x + p.width), -Infinity);
      const innerLeftX = minBlockerX - 24;
      const innerRightX = maxBlockerRight + 24;
      const isClear = (cx: number) =>
        cx > 12 &&
        cx < totalWidth - 12 &&
        midNodes.every((p) => cx < p.x - 10 || cx > p.x + p.width + 10);

      // Prefer a compact inner corridor when src is interior (surrounded by siblings) and the corridor is clear
      const hasLeftSibling = positionedNodes.some((p) => p.row === src.row && p.x < src.x);
      const hasRightSibling = positionedNodes.some((p) => p.row === src.row && p.x > src.x);
      if ((hasLeftSibling && hasRightSibling) && (isClear(innerLeftX) || isClear(innerRightX))) {
        const useInnerLeft = isClear(innerLeftX);
        const corridorX = useInnerLeft ? innerLeftX : innerRightX;
        const x1 = useInnerLeft ? src.x + 28 : src.x + src.width - 28;
        const y1 = src.y + src.height;
        const x2 = useInnerLeft ? dst.x + 28 : dst.x + dst.width - 28;
        const y2 = dst.y - 3;
        const cy1 = Math.round(y1 + (y2 - y1) * 0.32);
        const cy2 = Math.round(y1 + (y2 - y1) * 0.68);
        path = `M ${x1} ${y1} C ${corridorX} ${cy1}, ${corridorX} ${cy2}, ${x2} ${y2}`;
        mid = cubicPoint(0.5, x1, y1, corridorX, cy1, corridorX, cy2, x2, y2);
      } else {
        // Route skip-layer edge along the outer side gutter, swinging wide before Row 1 so it clears all node corners
        const useLeft = srcCenter <= totalWidth / 2;
        const laneOffset = useLeft ? leftLaneIdx++ : rightLaneIdx++;
        const gutterX = useLeft
          ? Math.max(4, CAP_PAD_X - 34 - (laneOffset % 2) * 8)
          : Math.min(totalWidth - 4, totalWidth - CAP_PAD_X + 34 + (laneOffset % 2) * 8);
        const x1 = useLeft ? src.x : src.x + src.width;
        const y1 = src.y + src.height * 0.56;
        const x2 = useLeft ? dst.x - 3 : dst.x + dst.width + 3;
        const y2 = dst.y + dst.height * 0.44;
        const cy1 = Math.round(y1 + (y2 - y1) * 0.08);
        const cy2 = Math.round(y1 + (y2 - y1) * 0.92);
        path = `M ${x1} ${y1} C ${gutterX} ${cy1}, ${gutterX} ${cy2}, ${x2} ${y2}`;
        mid = cubicPoint(0.5, x1, y1, gutterX, cy1, gutterX, cy2, x2, y2);
      }
    } else {
      // Standard calm top-to-bottom cubic Bezier
      const x1 = Math.round(src.x + src.width / 2);
      const y1 = src.y + src.height;
      const x2 = Math.round(dst.x + dst.width / 2);
      const y2 = dst.y - 3; // stop cleanly at arrow tip on top border
      const dy = Math.max(20, Math.round((y2 - y1) * 0.46));
      path = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
      mid = cubicPoint(0.5, x1, y1, x1, y1 + dy, x2, y2 - dy, x2, y2);
    }

    positionedEdges.push({
      id: edgeId,
      from: e.from,
      to: e.to,
      weight: e.weight,
      path,
      midX: mid.x,
      midY: mid.y,
      strokeWidth,
      isBackEdge,
    });

    connectedSets.get(e.from)!.add(e.to);
    connectedSets.get(e.to)!.add(e.from);
    edgeIdSets.get(e.from)!.add(edgeId);
    edgeIdSets.get(e.to)!.add(edgeId);
  }

  const connectedByNodeId: Record<string, ReadonlySet<string>> = {};
  const edgeIdsByNodeId: Record<string, ReadonlySet<string>> = {};
  for (const n of nodes) {
    connectedByNodeId[n.id] = connectedSets.get(n.id)!;
    edgeIdsByNodeId[n.id] = edgeIdSets.get(n.id)!;
  }

  return {
    nodes: positionedNodes,
    edges: positionedEdges,
    width: totalWidth,
    height: totalHeight,
    maxWeight,
    connectedByNodeId,
    edgeIdsByNodeId,
  };
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function normalizeChatStatus(raw: unknown): CapabilityChatRef['status'] {
  if (raw === 'needs_you') return 'needs_you';
  if (raw === 'failed' || raw === 'red') return 'failed';
  return 'done';
}

export function normalizeCapabilityGraphPayload(raw: unknown): CapabilityGraphPayload | null {
  const rec = asRecord(raw);
  if (!rec || rec.available !== true) return null;

  const rawNodes = Array.isArray(rec.nodes) ? rec.nodes : [];
  const nodes: CapabilityNode[] = [];
  const validIds = new Set<string>();

  for (const item of rawNodes) {
    const n = asRecord(item);
    if (!n || typeof n.id !== 'string' || !n.id.trim()) continue;
    const id = n.id.trim();
    if (validIds.has(id)) continue;
    validIds.add(id);

    const files = Array.isArray(n.files)
      ? n.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
      : [];

    const commits: CapabilityCommit[] = Array.isArray(n.commits)
      ? n.commits
          .map((c) => {
            const cr = asRecord(c);
            if (!cr) return null;
            const subject = typeof cr.subject === 'string' ? cr.subject.trim() : '';
            const hash = typeof cr.hash === 'string' ? cr.hash.trim() : '';
            if (!subject && !hash) return null;
            const when =
              typeof cr.when === 'string'
                ? cr.when
                : typeof cr.age === 'string'
                  ? cr.age
                  : '';
            return { hash: hash || 'local', when, subject: subject || hash };
          })
          .filter((c): c is CapabilityCommit => c !== null)
      : [];

    const chats: CapabilityChatRef[] = Array.isArray(n.chats)
      ? n.chats
          .map((ch) => {
            const cr = asRecord(ch);
            if (!cr) return null;
            const cid = typeof cr.id === 'string' ? cr.id.trim() : '';
            const title = typeof cr.title === 'string' ? cr.title.trim() : '';
            if (!cid && !title) return null;
            return {
              id: cid || title,
              title: title || cid,
              archived: Boolean(cr.archived),
              status: normalizeChatStatus(cr.status),
            };
          })
          .filter((c): c is CapabilityChatRef => c !== null)
      : [];

    nodes.push({
      id,
      label: typeof n.label === 'string' && n.label.trim() ? n.label.trim() : id,
      files,
      fileCount:
        typeof n.fileCount === 'number' && Number.isFinite(n.fileCount)
          ? Math.max(0, Math.round(n.fileCount))
          : files.length,
      commits,
      chats,
    });
  }

  const rawEdges = Array.isArray(rec.edges) ? rec.edges : [];
  const edgeMap = new Map<string, CapabilityEdge>();
  for (const item of rawEdges) {
    const e = asRecord(item);
    if (!e || typeof e.from !== 'string' || typeof e.to !== 'string') continue;
    const from = e.from.trim();
    const to = e.to.trim();
    if (!from || !to || from === to || !validIds.has(from) || !validIds.has(to)) continue;
    const weight =
      typeof e.weight === 'number' && Number.isFinite(e.weight)
        ? Math.max(1, Math.round(e.weight))
        : 1;
    const key = `${from}->${to}`;
    const prev = edgeMap.get(key);
    if (prev) {
      prev.weight += weight;
    } else {
      edgeMap.set(key, { from, to, weight });
    }
  }

  const edges = Array.from(edgeMap.values()).sort(
    (a, b) => b.weight - a.weight || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)
  );

  return {
    available: true,
    source: 'live',
    project: typeof rec.project === 'string' && rec.project.trim() ? rec.project.trim() : 'repo',
    head: typeof rec.head === 'string' ? rec.head : '',
    nodes,
    edges,
  };
}

// Authentic 9-domain mirror of rat/project_map.py _RAT_CAPABILITY_DOMAINS (all 136 non-init rat/*.py modules)
const RAT_DOMAIN_SPECS: ReadonlyArray<{
  id: string;
  label: string;
  fileCount: number;
  files: string[];
  stems: ReadonlySet<string>;
  subpkgs?: ReadonlySet<string>;
}> = [
  {
    id: 'ui',
    label: 'CLI Commands & UI',
    fileCount: 33,
    files: [
      'rat/cli.py',
      'rat/shell.py',
      'rat/commands/dispatch.py',
      'rat/commands/cmd_session.py',
      'rat/commands/cmd_routing.py',
      'rat/ui/dock.py',
      'rat/ui/layout.py',
      'rat/quick_actions.py',
    ],
    stems: new Set(['cli', 'shell', 'style', 'picker', 'pastes', 'notify', 'quick_actions', 'image_info']),
    subpkgs: new Set(['commands', 'ui']),
  },
  {
    id: 'flow',
    label: 'Turn Flow & Verifier',
    fileCount: 24,
    files: [
      'rat/flow.py',
      'rat/order.py',
      'rat/proof.py',
      'rat/verifier.py',
      'rat/tree.py',
      'rat/tool_loop.py',
      'rat/turn_verify.py',
      'rat/turn_flow.py',
      'rat/watcher.py',
      'rat/skills.py',
    ],
    stems: new Set([
      'flow', 'order', 'proof', 'ask', 'check_finder', 'verifier', 'tree', 'tool_loop',
      'turn_flow', 'turn_spec', 'turn_host', 'turn_log', 'turn_verify', 'turn_plan',
      'turn_context', 'turn_record', 'turn_events', 'turn_adapter', 'turn_budget',
      'outcomes', 'graph', 'intent', 'skills', 'watcher', 'retry',
    ]),
  },
  {
    id: 'routing',
    label: 'Routing, Models & Eval',
    fileCount: 14,
    files: [
      'rat/routing.py',
      'rat/learned_router.py',
      'rat/lanes.py',
      'rat/model_ladder.py',
      'rat/automode.py',
      'rat/optimal_stopping.py',
      'rat/evals.py',
      'rat/probe.py',
    ],
    stems: new Set([
      'routing', 'learned_router', 'routing_log', 'route_control', 'lanes', 'model_ladder',
      'models', 'escalation', 'automode', 'resource_policy', 'optimal_stopping',
      'evals', 'evolve', 'probe',
    ]),
  },
  {
    id: 'adapters',
    label: 'Provider Adapters',
    fileCount: 7,
    files: [
      'rat/adapters/base.py',
      'rat/adapters/claude_code.py',
      'rat/adapters/agy.py',
      'rat/adapters/codex.py',
      'rat/adapters/gemini.py',
      'rat/adapters/ollama.py',
      'rat/warm_pool.py',
    ],
    stems: new Set(['warm_pool', 'agy', 'claude_code', 'codex', 'gemini', 'ollama']),
    subpkgs: new Set(['adapters']),
  },
  {
    id: 'diet',
    label: 'Token Diet & Context',
    fileCount: 12,
    files: [
      'rat/token_diet.py',
      'rat/token_diet_radar.py',
      'rat/token_diet_surgical.py',
      'rat/multilang_slicer.py',
      'rat/context_controller.py',
      'rat/prompt_cache.py',
      'rat/handoff.py',
      'rat/rolling_summary.py',
    ],
    stems: new Set([
      'token_diet', 'token_diet_radar', 'token_diet_surgical', 'prompt_cache', 'prompting',
      'context_controller', 'context_guard', 'context', 'rolling_summary', 'handoff',
      'log_compressor', 'multilang_slicer', 'slicer', 'tokens',
    ]),
  },
  {
    id: 'vitals',
    label: 'Health, Quota & Cost',
    fileCount: 12,
    files: [
      'rat/health.py',
      'rat/vitals.py',
      'rat/quota_store.py',
      'rat/quota_screen.py',
      'rat/budget_guard.py',
      'rat/cost_report.py',
      'rat/efficiency.py',
      'rat/pricing.py',
    ],
    stems: new Set([
      'health', 'vitals', 'quota_store', 'quota_screen', 'agy_usage',
      'budget_guard', 'cost_report', 'cost_backfill', 'efficiency', 'pricing',
      'reset_log', 'runlog',
    ]),
  },
  {
    id: 'safety',
    label: 'Rules, Worktrees & Safety',
    fileCount: 12,
    files: [
      'rat/rules.py',
      'rat/rule_maker.py',
      'rat/secret_guard.py',
      'rat/permissions.py',
      'rat/worktree.py',
      'rat/leaf_space.py',
      'rat/hooks.py',
      'rat/patch.py',
    ],
    stems: new Set([
      'rules', 'rule_maker', 'secret_guard', 'permissions', 'hooks', 'patch', 'envfile',
      'worktree', 'leaf_space', 'lifeline', 'clean', 'park', 'exit_codes',
    ]),
  },
  {
    id: 'map',
    label: 'Archive, Board & Map',
    fileCount: 9,
    files: [
      'rat/project_map.py',
      'rat/board.py',
      'rat/archive.py',
      'rat/archive_state.py',
      'rat/line.py',
      'rat/coupling.py',
      'rat/search.py',
      'rat/project_files.py',
      'rat/github_ctx.py',
    ],
    stems: new Set([
      'archive', 'archive_state', 'board', 'line', 'project_map', 'coupling',
      'search', 'project_files', 'github_ctx',
    ]),
  },
  {
    id: 'store',
    label: 'Store, Engine & Ledger',
    fileCount: 13,
    files: [
      'rat/store.py',
      'rat/session.py',
      'rat/engine.py',
      'rat/application.py',
      'rat/runtime.py',
      'rat/config.py',
      'rat/ledger.py',
      'rat/procs.py',
      'rat/jobs.py',
    ],
    stems: new Set([
      'store', 'session', 'engine', 'application', 'runtime', 'config', 'jsonio',
      'procs', 'execution_contracts', 'jobs', 'subchat', 'ledger', 'log',
    ]),
  },
];

// Measured real static AST import counts across all 136 non-init rat/*.py files
const RAT_FALLBACK_EDGES: readonly CapabilityEdge[] = [
  { from: 'ui', to: 'store', weight: 60 },
  { from: 'flow', to: 'store', weight: 38 },
  { from: 'ui', to: 'routing', weight: 30 },
  { from: 'ui', to: 'safety', weight: 23 },
  { from: 'ui', to: 'flow', weight: 19 },
  { from: 'ui', to: 'vitals', weight: 18 },
  { from: 'vitals', to: 'store', weight: 17 },
  { from: 'flow', to: 'safety', weight: 14 },
  { from: 'map', to: 'store', weight: 13 },
  { from: 'routing', to: 'flow', weight: 12 },
  { from: 'routing', to: 'store', weight: 10 },
  { from: 'diet', to: 'store', weight: 10 },
  { from: 'safety', to: 'store', weight: 10 },
  { from: 'flow', to: 'diet', weight: 10 },
  { from: 'flow', to: 'adapters', weight: 9 },
  { from: 'ui', to: 'diet', weight: 7 },
  { from: 'map', to: 'flow', weight: 6 },
  { from: 'adapters', to: 'safety', weight: 5 },
  { from: 'vitals', to: 'routing', weight: 5 },
  { from: 'diet', to: 'vitals', weight: 2 },
];

const ECP_FALLBACK_NODES: readonly Omit<CapabilityNode, 'chats'>[] = [
  {
    id: 'ecp/vision',
    label: 'Vision',
    files: ['ecp/vision/encoder.py', 'ecp/vision/tracker.py', 'ecp/vision/frames.py'],
    fileCount: 7,
    commits: [{ hash: 'a91c4e2', when: '2d ago', subject: 'Tighten frame buffer pooling in vision encoder' }],
  },
  {
    id: 'ecp/audio',
    label: 'Audio',
    files: ['ecp/audio/vad.py', 'ecp/audio/spectrogram.py'],
    fileCount: 5,
    commits: [{ hash: '8f3b110', when: '4d ago', subject: 'Reduce VAD latency on 16kHz streams' }],
  },
  {
    id: 'ecp/local_ai',
    label: 'Local AI',
    files: ['ecp/local_ai/runtime.py', 'ecp/local_ai/quant.py', 'ecp/local_ai/cache.py'],
    fileCount: 6,
    commits: [{ hash: 'c42d09a', when: '1d ago', subject: 'Add INT4 weight cache warmup for local inference' }],
  },
  {
    id: 'ecp/arbitration',
    label: 'Arbitration',
    files: ['ecp/arbitration/policy.py', 'ecp/arbitration/scorer.py', 'ecp/arbitration/gate.py'],
    fileCount: 5,
    commits: [{ hash: 'e71f2bc', when: '18h ago', subject: 'Balance cross-modal confidence weighting' }],
  },
  {
    id: 'ecp/memory',
    label: 'Memory',
    files: ['ecp/memory/episodic.py', 'ecp/memory/index.py'],
    fileCount: 4,
    commits: [{ hash: '52b891e', when: '3d ago', subject: 'Cap episodic ring buffer to 2048 spans' }],
  },
  {
    id: 'ecp/core',
    label: 'Core Bus',
    files: ['ecp/core/bus.py', 'ecp/core/types.py', 'ecp/core/clock.py'],
    fileCount: 6,
    commits: [{ hash: '19d0f44', when: '5d ago', subject: 'Make monotonic clock injectable across modules' }],
  },
];

const ECP_FALLBACK_EDGES: readonly CapabilityEdge[] = [
  { from: 'ecp/arbitration', to: 'ecp/vision', weight: 6 },
  { from: 'ecp/arbitration', to: 'ecp/audio', weight: 5 },
  { from: 'ecp/arbitration', to: 'ecp/local_ai', weight: 7 },
  { from: 'ecp/arbitration', to: 'ecp/memory', weight: 4 },
  { from: 'ecp/vision', to: 'ecp/core', weight: 8 },
  { from: 'ecp/audio', to: 'ecp/core', weight: 5 },
  { from: 'ecp/local_ai', to: 'ecp/core', weight: 6 },
  { from: 'ecp/memory', to: 'ecp/core', weight: 4 },
];

function stemOfFile(filePath: string): string {
  const clean = filePath.replace(/^\.?\//, '');
  const base = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
}

function subpkgOfRatFile(filePath: string): string | null {
  const clean = filePath.replace(/^\.?\//, '').toLowerCase();
  const parts = clean.split('/');
  if (parts.length >= 3 && parts[0] === 'rat') {
    return parts[1];
  }
  return null;
}

function fileMatchesRatSpec(
  filePath: string,
  spec: (typeof RAT_DOMAIN_SPECS)[number]
): boolean {
  const sub = subpkgOfRatFile(filePath);
  if (sub && spec.subpkgs?.has(sub)) return true;
  return spec.stems.has(stemOfFile(filePath));
}

function toCapabilityChatRef(node: WorkNode): CapabilityChatRef {
  return {
    id: node.id,
    title: node.title,
    archived: Boolean(node.archived),
    status: normalizeChatStatus(node.status),
  };
}

function formatAgeFromMinutes(mins: number): string {
  if (mins < 60) return `${Math.max(1, Math.round(mins))}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / (60 * 24))}d ago`;
}

/**
 * Builds a deterministic 0-token fallback Capability Graph when RAT core is offline or in sample mode.
 * Chats are tied ONLY when a WorkNode's touched files genuinely map to that capability domain
 * (empty domains legitimately have `chats: []` — never invents fake chats).
 */
export function buildFallbackCapabilityGraph(
  repoId: string,
  repoNodes: readonly WorkNode[] = []
): CapabilityGraphPayload {
  const lower = repoId.trim().toLowerCase();
  const realNodes = repoNodes.filter((n) => !n.isCollapsedStack);

  if (lower === 'rat') {
    const nodes: CapabilityNode[] = RAT_DOMAIN_SPECS.map((spec) => {
      const tiedNodes = realNodes.filter((wn) =>
        wn.files.some((f) => fileMatchesRatSpec(f.path, spec))
      );
      const fileSet = new Set(spec.files);
      for (const wn of tiedNodes) {
        for (const f of wn.files) {
          if (fileMatchesRatSpec(f.path, spec)) fileSet.add(f.path);
        }
      }
      const commits: CapabilityCommit[] = tiedNodes.slice(0, 3).map((wn) => ({
        hash: wn.id.slice(0, 7),
        when: formatAgeFromMinutes(wn.updatedMinutesAgo),
        subject: wn.title,
      }));
      return {
        id: spec.id,
        label: spec.label,
        files: Array.from(fileSet).sort(),
        fileCount: Math.max(spec.fileCount, fileSet.size),
        commits,
        chats: tiedNodes.map(toCapabilityChatRef),
      };
    });

    return {
      available: true,
      source: 'fallback',
      project: repoId,
      head: 'sample',
      nodes,
      edges: [...RAT_FALLBACK_EDGES],
    };
  }

  if (lower === 'embodied-crossmodal-perception' || lower === 'ecp') {
    const nodes: CapabilityNode[] = ECP_FALLBACK_NODES.map((spec) => {
      const prefix = `${spec.id.toLowerCase()}/`;
      const tiedNodes = realNodes.filter((wn) =>
        wn.files.some((f) => f.path.replace(/^\.?\//, '').toLowerCase().startsWith(prefix))
      );
      return {
        ...spec,
        chats: tiedNodes.map(toCapabilityChatRef),
      };
    });
    return {
      available: true,
      source: 'fallback',
      project: repoId,
      head: 'sample',
      nodes,
      edges: [...ECP_FALLBACK_EDGES],
    };
  }

  // Generic deterministic fallback for any other repo: group strictly by touched top-level directory
  const byDir = new Map<string, { files: Set<string>; nodes: WorkNode[] }>();
  for (const wn of realNodes) {
    const dirs = new Set<string>();
    for (const f of wn.files) {
      const clean = f.path.replace(/^\.?\//, '');
      if (!clean) continue;
      const slash = clean.indexOf('/');
      const dir = slash > 0 ? clean.slice(0, slash) : 'root';
      dirs.add(dir);
      let entry = byDir.get(dir);
      if (!entry) {
        entry = { files: new Set(), nodes: [] };
        byDir.set(dir, entry);
      }
      entry.files.add(clean);
    }
    for (const dir of dirs) {
      byDir.get(dir)!.nodes.push(wn);
    }
  }

  const nodes: CapabilityNode[] = Array.from(byDir.entries())
    .sort((a, b) => b[1].files.size - a[1].files.size || a[0].localeCompare(b[0]))
    .map(([dir, info]) => ({
      id: dir,
      label: dir === 'root' ? 'Repository Root' : dir.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      files: Array.from(info.files).sort(),
      fileCount: info.files.size,
      commits: info.nodes.slice(0, 3).map((wn) => ({
        hash: wn.id.slice(0, 7),
        when: formatAgeFromMinutes(wn.updatedMinutesAgo),
        subject: wn.title,
      })),
      chats: info.nodes.map(toCapabilityChatRef),
    }));

  // Infer lightweight co-change edges when a work node spans two domains
  const coEdgeMap = new Map<string, CapabilityEdge>();
  for (const wn of realNodes) {
    const dirs = Array.from(
      new Set(
        wn.files
          .map((f) => {
            const clean = f.path.replace(/^\.?\//, '');
            const slash = clean.indexOf('/');
            return slash > 0 ? clean.slice(0, slash) : 'root';
          })
          .filter((d) => byDir.has(d))
      )
    ).sort();
    for (let i = 0; i < dirs.length - 1; i++) {
      const key = `${dirs[i]}->${dirs[i + 1]}`;
      const prev = coEdgeMap.get(key);
      if (prev) prev.weight += 1;
      else coEdgeMap.set(key, { from: dirs[i], to: dirs[i + 1], weight: 1 });
    }
  }

  return {
    available: true,
    source: 'fallback',
    project: repoId,
    head: 'sample',
    nodes,
    edges: Array.from(coEdgeMap.values()),
  };
}
