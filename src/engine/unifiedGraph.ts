import type { CapabilityEdge, CapabilityNode } from './capabilityGraph';
import type { GraphBounds } from './graphLayout';
import {
  buildBezierPath,
  isSettledStatus,
  NODE_HEIGHT,
  NODE_WIDTH,
  type BoardCouplingRecord,
  type LayoutEdge,
  type NodePosition,
  type PositionedNode,
  type WorkNode,
} from './workGraph';

export type UnifiedCanvasLens = 'unified' | 'architecture' | 'work';

export interface UnifiedDomainRegion {
  domain: CapabilityNode;
  col: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  isExpanded: boolean;
  workNodeIds: string[];
  activeCount: number;
  needsYouCount: number;
  redCount: number;
  provenCount: number;
  /** Semantic architectural tier for calm visual distinction. */
  tier: 'surface' | 'orchestration' | 'execution' | 'foundation';
}

export interface UnifiedDomainEdge {
  id: string;
  from: string;
  to: string;
  weight: number;
  path: string;
  midX: number;
  midY: number;
  strokeWidth: number;
  isBackEdge: boolean;
  isSameCol: boolean;
  /** True for the primary architectural backbone shown quietly by default. */
  isPrimary: boolean;
}

export interface UnifiedGraphLayout {
  lens: UnifiedCanvasLens;
  regions: UnifiedDomainRegion[];
  regionById: Record<string, UnifiedDomainRegion>;
  domainEdges: UnifiedDomainEdge[];
  nodes: PositionedNode[];
  edges: LayoutEdge[];
  domainIdByWorkNodeId: Record<string, string>;
  connectedDomainsById: Record<string, ReadonlySet<string>>;
  domainEdgeIdsByDomainId: Record<string, ReadonlySet<string>>;
  bounds: GraphBounds;
}

const DOMAIN_COMPACT_W = 248;
const DOMAIN_COMPACT_H = 88;
const DOMAIN_HEADER_H = 44;
const DOMAIN_PAD_X = 16;
const DOMAIN_PAD_BOTTOM = 16;
const INNER_GAP_X = 32;
const INNER_GAP_Y = 18;
const DOMAIN_COL_GAP = 92;
const DOMAIN_ROW_GAP = 30;
const CANVAS_PAD = 56;

// Preferred architectural columns for RAT's 9 real subsystems (left-to-right flow: Surface -> Orchestration -> Execution -> Core)
const RAT_PREFERRED_COL: Readonly<Record<string, number>> = {
  ui: 0,
  map: 0,
  flow: 1,
  routing: 1,
  diet: 2,
  adapters: 2,
  vitals: 2,
  safety: 3,
  store: 3,
};

const RAT_PREFERRED_ROW_ORDER: Readonly<Record<string, number>> = {
  ui: 0,
  map: 1,
  flow: 0,
  routing: 1,
  diet: 0,
  adapters: 1,
  vitals: 2,
  safety: 0,
  store: 1,
};

// Extra stem hints matching rat/project_map.py for work nodes touching files outside sample lists
const RAT_EXTRA_STEM_TO_DOMAIN: Readonly<Record<string, string>> = {
  cli: 'ui',
  shell: 'ui',
  style: 'ui',
  picker: 'ui',
  pastes: 'ui',
  notify: 'ui',
  quick_actions: 'ui',
  retry: 'flow',
  flow: 'flow',
  order: 'flow',
  proof: 'flow',
  verifier: 'flow',
  tree: 'flow',
  tool_loop: 'flow',
  watcher: 'flow',
  skills: 'flow',
  routing: 'routing',
  learned_router: 'routing',
  lanes: 'routing',
  model_ladder: 'routing',
  automode: 'routing',
  evals: 'routing',
  probe: 'routing',
  warm_pool: 'adapters',
  token_diet: 'diet',
  slicer: 'diet',
  multilang_slicer: 'diet',
  context: 'diet',
  context_controller: 'diet',
  handoff: 'diet',
  prompt_cache: 'diet',
  health: 'vitals',
  vitals: 'vitals',
  quota_store: 'vitals',
  budget_guard: 'vitals',
  cost_report: 'vitals',
  rules: 'safety',
  secret_guard: 'safety',
  permissions: 'safety',
  worktree: 'safety',
  leaf_space: 'safety',
  exit_codes: 'safety',
  project_map: 'map',
  board: 'map',
  archive: 'map',
  coupling: 'map',
  store: 'store',
  session: 'store',
  engine: 'store',
  runtime: 'store',
  config: 'store',
  ledger: 'store',
};

function normFile(p: string): string {
  return p.replace(/^\.?\//, '').trim().toLowerCase();
}

function stemOf(p: string): string {
  const clean = normFile(p);
  const base = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

function cubicMidpoint(
  x0: number,
  y0: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x3: number,
  y3: number
): { x: number; y: number } {
  const t = 0.5;
  const u = 0.5;
  const x = u * u * u * x0 + 3 * u * u * t * cx1 + 3 * u * t * t * cx2 + t * t * t * x3;
  const y = u * u * u * y0 + 3 * u * u * t * cy1 + 3 * u * t * t * cy2 + t * t * t * y3;
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Deterministically assigns each WorkNode to its primary CapabilityNode domain
 * using touched files, sharedFile hints, capability chat links, and parent inheritance.
 */
export function assignWorkNodesToDomains(
  workNodes: readonly WorkNode[],
  domains: readonly CapabilityNode[]
): Record<string, string> {
  const result: Record<string, string> = {};
  if (domains.length === 0 || workNodes.length === 0) return result;

  const domainIdSet = new Set(domains.map((d) => d.id));
  const exactFileToDomain = new Map<string, string>();
  const stemToDomain = new Map<string, string>();
  const chatIdToDomain = new Map<string, string>();

  for (const d of domains) {
    for (const f of d.files) {
      const nf = normFile(f);
      if (nf) {
        exactFileToDomain.set(nf, d.id);
        const st = stemOf(nf);
        if (st && !stemToDomain.has(st)) {
          stemToDomain.set(st, d.id);
        }
      }
    }
    for (const ch of d.chats) {
      if (ch.id && !chatIdToDomain.has(ch.id)) {
        chatIdToDomain.set(ch.id, d.id);
      }
    }
  }

  const scoreDomainForNode = (node: WorkNode): string | null => {
    const votes = new Map<string, number>();
    const addVote = (domId: string | undefined, weight: number) => {
      if (!domId || !domainIdSet.has(domId)) return;
      votes.set(domId, (votes.get(domId) ?? 0) + weight);
    };

    const candidateFiles: string[] = [];
    if (node.sharedFile) candidateFiles.push(node.sharedFile);
    for (const f of node.files) {
      if (f.path) candidateFiles.push(f.path);
    }

    for (const rawPath of candidateFiles) {
      const nf = normFile(rawPath);
      if (!nf) continue;

      // 1. Exact path hit
      const exact = exactFileToDomain.get(nf);
      if (exact) {
        addVote(exact, 6);
        continue;
      }

      // 2. Prefix match (e.g. ecp/vision/foo.py -> ecp/vision, rat/commands/x.py -> ui, src/foo -> src)
      if (nf.startsWith('rat/commands/') || nf.startsWith('rat/ui/')) {
        addVote('ui', 5);
        continue;
      }
      if (nf.startsWith('rat/adapters/')) {
        addVote('adapters', 5);
        continue;
      }
      for (const d of domains) {
        const prefix = `${d.id.toLowerCase()}/`;
        if (nf.startsWith(prefix)) {
          addVote(d.id, 4);
        }
      }

      // 3. Stem match (explicit RAT table or observed domain file stems)
      const st = stemOf(nf);
      if (st) {
        if (nf.startsWith('rat/') && RAT_EXTRA_STEM_TO_DOMAIN[st]) {
          addVote(RAT_EXTRA_STEM_TO_DOMAIN[st], 4);
        } else if (stemToDomain.has(st)) {
          addVote(stemToDomain.get(st), 3);
        }
      }
    }

    // 4. Direct chat tie from backend /api/rat/capability-graph
    const chatHit = chatIdToDomain.get(node.id);
    if (chatHit) {
      addVote(chatHit, 2);
    }

    if (votes.size === 0) return null;
    let bestId: string | null = null;
    let bestScore = -1;
    for (const [domId, score] of votes.entries()) {
      if (score > bestScore || (score === bestScore && bestId && domId < bestId)) {
        bestId = domId;
        bestScore = score;
      }
    }
    return bestId;
  };

  // Pass 1: direct file/chat assignment
  for (const wn of workNodes) {
    const matched = scoreDomainForNode(wn);
    if (matched) {
      result[wn.id] = matched;
    }
  }

  // Pass 2: inherit from parent node for non-code doc/check follow-ups so branch links stay local
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const wn of workNodes) {
      if (result[wn.id]) continue;
      for (const pid of wn.parentIds) {
        if (result[pid]) {
          result[wn.id] = result[pid];
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }

  // Pass 3: fallback to 'map' (if present) or first domain so no work node is ever orphaned
  const fallbackDom = domainIdSet.has('map') ? 'map' : domains[0].id;
  for (const wn of workNodes) {
    if (!result[wn.id]) {
      result[wn.id] = fallbackDom;
    }
  }

  return result;
}

function assignDomainColumns(
  domains: readonly CapabilityNode[],
  edges: readonly CapabilityEdge[]
): { colById: Map<string, number>; backEdgeKeys: Set<string> } {
  const domainIds = new Set(domains.map((d) => d.id));
  const validEdges = edges.filter(
    (e) => e.from !== e.to && domainIds.has(e.from) && domainIds.has(e.to)
  );

  // Check if this is the canonical RAT architecture (uses crisp 4-column semantic architectural tiers)
  const isRatArch =
    domains.length >= 5 &&
    domains.every((d) => d.id in RAT_PREFERRED_COL);

  if (isRatArch) {
    const colById = new Map<string, number>();
    for (const d of domains) {
      colById.set(d.id, RAT_PREFERRED_COL[d.id] ?? 0);
    }
    const backEdgeKeys = new Set<string>();
    for (const e of validEdges) {
      if ((colById.get(e.to) ?? 0) < (colById.get(e.from) ?? 0)) {
        backEdgeKeys.add(`${e.from}->${e.to}`);
      }
    }
    return { colById, backEdgeKeys };
  }

  // Generic topological longest-path column assignment for any repo (e.g. ECP, beauty-ai, custom repos)
  const forwardAdj = new Map<string, string[]>();
  for (const d of domains) forwardAdj.set(d.id, []);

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

  const colById = new Map<string, number>();
  for (const d of domains) colById.set(d.id, 0);

  for (let pass = 0; pass < domains.length; pass++) {
    let changed = false;
    for (const e of sortedEdges) {
      if (backEdgeKeys.has(`${e.from}->${e.to}`)) continue;
      const sc = colById.get(e.from) ?? 0;
      const dc = colById.get(e.to) ?? 0;
      if (dc <= sc) {
        colById.set(e.to, sc + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // If no edges exist at all (disconnected folders), arrange neatly in a 2- or 3-column grid
  if (validEdges.length === 0 && domains.length >= 3) {
    const cols = domains.length >= 5 ? 3 : 2;
    domains.forEach((d, idx) => {
      colById.set(d.id, idx % cols);
    });
  }

  return { colById, backEdgeKeys };
}

function tierForColumn(col: number, totalCols: number): UnifiedDomainRegion['tier'] {
  if (col === 0) return 'surface';
  if (col >= totalCols - 1 && totalCols >= 2) return 'foundation';
  if (col === 1) return 'orchestration';
  return 'execution';
}

function buildSmartWorkEdgePath(
  src: PositionedNode,
  dst: PositionedNode
): { x1: number; y1: number; x2: number; y2: number; path: string; midX: number; midY: number } {
  const sameCol = Math.abs(src.x - dst.x) < 48;
  if (sameCol) {
    // Stacked vertically inside the same domain: route cleanly bottom-to-top (or top-to-bottom)
    const srcAbove = src.y <= dst.y;
    const x1 = Math.round(src.x + src.width / 2);
    const y1 = srcAbove ? src.y + src.height : src.y;
    const x2 = Math.round(dst.x + dst.width / 2);
    const y2 = srcAbove ? dst.y : dst.y + dst.height;
    const dy = Math.max(16, Math.round(Math.abs(y2 - y1) * 0.45));
    const cy1 = srcAbove ? y1 + dy : y1 - dy;
    const cy2 = srcAbove ? y2 - dy : y2 + dy;
    const path = `M ${x1} ${y1} C ${x1} ${cy1}, ${x2} ${cy2}, ${x2} ${y2}`;
    const mid = cubicMidpoint(x1, y1, x1, cy1, x2, cy2, x2, y2);
    return { x1, y1, x2, y2, path, midX: mid.x, midY: mid.y };
  }

  const leftToRight = dst.x >= src.x;
  if (leftToRight) {
    const x1 = src.x + src.width;
    const y1 = Math.round(src.y + src.height / 2);
    const x2 = dst.x;
    const y2 = Math.round(dst.y + dst.height / 2);
    return {
      x1,
      y1,
      x2,
      y2,
      path: buildBezierPath(x1, y1, x2, y2),
      midX: Math.round((x1 + x2) / 2),
      midY: Math.round((y1 + y2) / 2),
    };
  }

  // Right-to-left cross-domain work lineage (e.g. Token Diet -> Turn Flow)
  const x1 = src.x;
  const y1 = Math.round(src.y + src.height / 2);
  const x2 = dst.x + dst.width;
  const y2 = Math.round(dst.y + dst.height / 2);
  const dx = Math.max(44, Math.round(Math.abs(x1 - x2) * 0.42));
  const cx1 = x1 - dx;
  const cx2 = x2 + dx;
  const path = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`;
  const mid = cubicMidpoint(x1, y1, cx1, y1, cx2, y2, x2, y2);
  return { x1, y1, x2, y2, path, midX: mid.x, midY: mid.y };
}

function buildSharedFileArc(
  a: PositionedNode,
  b: PositionedNode
): { x1: number; y1: number; x2: number; y2: number; path: string; midX: number; midY: number } {
  const sameCol = Math.abs(a.x - b.x) < 48;
  if (sameCol) {
    const top = a.y <= b.y ? a : b;
    const bottom = a.y <= b.y ? b : a;
    const x1 = Math.round(top.x + top.width * 0.72);
    const y1 = top.y + top.height;
    const x2 = Math.round(bottom.x + bottom.width * 0.72);
    const y2 = bottom.y;
    const midX = Math.round((x1 + x2) / 2);
    const midY = Math.round((y1 + y2) / 2);
    const path = `M ${x1} ${y1} Q ${midX + 18} ${midY}, ${x2} ${y2}`;
    return { x1, y1, x2, y2, path, midX: midX + 10, midY };
  }
  const left = a.x <= b.x ? a : b;
  const right = a.x <= b.x ? b : a;
  const x1 = Math.round(left.x + left.width / 2);
  const y1 = left.y;
  const x2 = Math.round(right.x + right.width / 2);
  const y2 = right.y;
  const midX = Math.round((x1 + x2) / 2);
  const liftY = Math.min(y1, y2) - 38;
  const path = `M ${x1} ${y1} Q ${midX} ${liftY}, ${x2} ${y2}`;
  return { x1, y1, x2, y2, path, midX, midY: Math.round((y1 + y2 + 2 * liftY) / 4) };
}

/**
 * Pure deterministic Unified Architecture + Work Graph Layout Engine.
 * Renders the repository's real Capability Dependency Graph AND active Work Graph nodes
 * together on ONE cohesive 2D canvas with zero overlapping regions or cards.
 */
export function computeUnifiedGraphLayout(params: {
  lens: UnifiedCanvasLens;
  domains: readonly CapabilityNode[];
  domainEdges: readonly CapabilityEdge[];
  workNodes: readonly WorkNode[];
  customPositions?: Readonly<Record<string, NodePosition>>;
  userEdgeKeys?: ReadonlySet<string>;
  explicitCouplings?: readonly BoardCouplingRecord[];
}): UnifiedGraphLayout {
  const {
    lens,
    domains,
    domainEdges: rawDomainEdges,
    workNodes,
    customPositions = {},
    userEdgeKeys = new Set<string>(),
    explicitCouplings = [],
  } = params;

  if (domains.length === 0) {
    return {
      lens,
      regions: [],
      regionById: {},
      domainEdges: [],
      nodes: [],
      edges: [],
      domainIdByWorkNodeId: {},
      connectedDomainsById: {},
      domainEdgeIdsByDomainId: {},
      bounds: {
        minX: 0,
        minY: 0,
        maxX: DOMAIN_COMPACT_W,
        maxY: DOMAIN_COMPACT_H,
        width: DOMAIN_COMPACT_W,
        height: DOMAIN_COMPACT_H,
      },
    };
  }

  const domainIdByWorkNodeId = assignWorkNodesToDomains(workNodes, domains);
  const workNodesByDomain = new Map<string, WorkNode[]>();
  for (const d of domains) workNodesByDomain.set(d.id, []);
  for (const wn of workNodes) {
    const domId = domainIdByWorkNodeId[wn.id];
    if (domId && workNodesByDomain.has(domId)) {
      workNodesByDomain.get(domId)!.push(wn);
    }
  }

  // Sort work nodes inside each domain cleanly (upstream/older parents first)
  for (const list of workNodesByDomain.values()) {
    list.sort((a, b) => a.createdOrder - b.createdOrder || a.id.localeCompare(b.id));
  }

  const { colById, backEdgeKeys } = assignDomainColumns(domains, rawDomainEdges);
  const colBuckets = new Map<number, CapabilityNode[]>();
  for (const d of domains) {
    const c = colById.get(d.id) ?? 0;
    const list = colBuckets.get(c) ?? [];
    list.push(d);
    colBuckets.set(c, list);
  }

  const sortedCols = Array.from(colBuckets.keys()).sort((a, b) => a - b);
  const totalCols = sortedCols.length;
  const colIndexMap = new Map(sortedCols.map((c, idx) => [c, idx]));

  // Precompute dimensions of every domain region based on lens & member work nodes
  const sizeByDomain = new Map<
    string,
    { width: number; height: number; isExpanded: boolean; innerCols: number; maxPerCol: number }
  >();

  for (const d of domains) {
    const members = workNodesByDomain.get(d.id) ?? [];
    const isExpanded = lens === 'unified' && members.length > 0;
    if (!isExpanded) {
      sizeByDomain.set(d.id, {
        width: DOMAIN_COMPACT_W,
        height: DOMAIN_COMPACT_H,
        isExpanded: false,
        innerCols: 0,
        maxPerCol: 0,
      });
    } else {
      const maxPerCol = members.length <= 3 ? members.length : Math.ceil(members.length / 2);
      const innerCols = Math.ceil(members.length / maxPerCol);
      const innerW = innerCols * NODE_WIDTH + Math.max(0, innerCols - 1) * INNER_GAP_X;
      const innerH = maxPerCol * NODE_HEIGHT + Math.max(0, maxPerCol - 1) * INNER_GAP_Y;
      sizeByDomain.set(d.id, {
        width: innerW + DOMAIN_PAD_X * 2,
        height: DOMAIN_HEADER_H + innerH + DOMAIN_PAD_BOTTOM,
        isExpanded: true,
        innerCols,
        maxPerCol,
      });
    }
  }

  // Sort domains within each column deterministically
  const inDegreeWeight = new Map<string, number>();
  for (const e of rawDomainEdges) {
    inDegreeWeight.set(e.to, (inDegreeWeight.get(e.to) ?? 0) + e.weight);
  }

  const colHeights: number[] = [];
  const colWidths: number[] = [];
  const orderedColumns: CapabilityNode[][] = [];

  for (const colKey of sortedCols) {
    const list = [...(colBuckets.get(colKey) ?? [])];
    list.sort((a, b) => {
      const prefA = RAT_PREFERRED_ROW_ORDER[a.id];
      const prefB = RAT_PREFERRED_ROW_ORDER[b.id];
      if (prefA !== undefined && prefB !== undefined && prefA !== prefB) {
        return prefA - prefB;
      }
      const memDiff = (workNodesByDomain.get(b.id)?.length ?? 0) - (workNodesByDomain.get(a.id)?.length ?? 0);
      if (memDiff !== 0) return memDiff;
      const degDiff = (inDegreeWeight.get(b.id) ?? 0) - (inDegreeWeight.get(a.id) ?? 0);
      if (degDiff !== 0) return degDiff;
      return a.label.localeCompare(b.label);
    });
    orderedColumns.push(list);
    const maxW = Math.max(
      DOMAIN_COMPACT_W,
      ...list.map((d) => sizeByDomain.get(d.id)!.width)
    );
    const totalH =
      list.reduce((sum, d) => sum + sizeByDomain.get(d.id)!.height, 0) +
      Math.max(0, list.length - 1) * DOMAIN_ROW_GAP;
    colWidths.push(maxW);
    colHeights.push(totalH);
  }

  const maxColHeight = Math.max(DOMAIN_COMPACT_H, ...colHeights);

  // Place domain regions and internal work nodes with zero overlap
  const regions: UnifiedDomainRegion[] = [];
  const regionById: Record<string, UnifiedDomainRegion> = {};
  const positionedNodes: PositionedNode[] = [];

  const workById = new Map(workNodes.map((n) => [n.id, n]));
  const incomingWork = new Set<string>();
  const outgoingWork = new Set<string>();
  for (const wn of workNodes) {
    for (const pid of wn.parentIds) {
      if (pid !== wn.id && workById.has(pid)) {
        incomingWork.add(wn.id);
        outgoingWork.add(pid);
      }
    }
  }

  let cursorX = CANVAS_PAD;
  for (let cIdx = 0; cIdx < orderedColumns.length; cIdx++) {
    const list = orderedColumns[cIdx];
    const colW = colWidths[cIdx];
    const colH = colHeights[cIdx];
    let cursorY = CANVAS_PAD + Math.round((maxColHeight - colH) / 2);

    list.forEach((domain, rIdx) => {
      const sz = sizeByDomain.get(domain.id)!;
      const members = workNodesByDomain.get(domain.id) ?? [];
      const regionX = cursorX + Math.round((colW - sz.width) / 2);
      const regionY = cursorY;

      const region: UnifiedDomainRegion = {
        domain,
        col: cIdx,
        row: rIdx,
        x: regionX,
        y: regionY,
        width: sz.width,
        height: sz.height,
        isExpanded: sz.isExpanded,
        workNodeIds: members.map((m) => m.id),
        activeCount: members.filter((m) => !isSettledStatus(m.status)).length,
        needsYouCount: members.filter((m) => m.status === 'needs_you').length,
        redCount: members.filter((m) => m.status === 'red').length,
        provenCount: members.filter((m) => isSettledStatus(m.status)).length,
        tier: tierForColumn(cIdx, totalCols),
      };
      regions.push(region);
      regionById[domain.id] = region;

      if (sz.isExpanded) {
        members.forEach((wn, mIdx) => {
          const innerCol = Math.floor(mIdx / sz.maxPerCol);
          const innerRow = mIdx % sz.maxPerCol;
          const autoX = regionX + DOMAIN_PAD_X + innerCol * (NODE_WIDTH + INNER_GAP_X);
          const autoY = regionY + DOMAIN_HEADER_H + innerRow * (NODE_HEIGHT + INNER_GAP_Y);
          const custom = customPositions[wn.id];
          positionedNodes.push({
            node: wn,
            depth: cIdx,
            x: custom ? custom.x : autoX,
            y: custom ? custom.y : autoY,
            width: NODE_WIDTH,
            height: NODE_HEIGHT,
            hasIncoming: incomingWork.has(wn.id),
            hasOutgoing: outgoingWork.has(wn.id),
          });
        });
      }

      cursorY += sz.height + DOMAIN_ROW_GAP;
    });

    cursorX += colW + DOMAIN_COL_GAP;
  }

  // Build Architectural AST Edges between domain regions
  const validDomainEdges = rawDomainEdges.filter(
    (e) => e.from !== e.to && Boolean(regionById[e.from]) && Boolean(regionById[e.to])
  );
  const maxWeight = Math.max(1, ...validDomainEdges.map((e) => e.weight));
  const sortedValidDomainEdges = [...validDomainEdges].sort(
    (a, b) => b.weight - a.weight || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)
  );

  // Pick top forward architectural edges as default visible backbone (calm canvas, full graph on hover/select)
  const primarySet = new Set<string>();
  const outPrimaryCount = new Map<string, number>();
  for (const e of sortedValidDomainEdges) {
    const src = regionById[e.from];
    const dst = regionById[e.to];
    if (!src || !dst) continue;
    const key = `${e.from}->${e.to}`;
    const isBack = dst.col < src.col || backEdgeKeys.has(key);
    const outC = outPrimaryCount.get(e.from) ?? 0;
    if (!isBack && (outC < 2 || e.weight >= 12) && primarySet.size < 14) {
      primarySet.add(key);
      outPrimaryCount.set(e.from, outC + 1);
    }
  }
  // Ensure every domain with any edge has at least 1 primary connection visible
  for (const d of domains) {
    const hasPrimary = sortedValidDomainEdges.some(
      (e) => (e.from === d.id || e.to === d.id) && primarySet.has(`${e.from}->${e.to}`)
    );
    if (!hasPrimary) {
      const first = sortedValidDomainEdges.find((e) => e.from === d.id || e.to === d.id);
      if (first) primarySet.add(`${first.from}->${first.to}`);
    }
  }

  const connectedSets = new Map<string, Set<string>>();
  const edgeIdSets = new Map<string, Set<string>>();
  for (const d of domains) {
    connectedSets.set(d.id, new Set([d.id]));
    edgeIdSets.set(d.id, new Set());
  }

  const positionedDomainEdges: UnifiedDomainEdge[] = [];
  for (const e of sortedValidDomainEdges) {
    const src = regionById[e.from]!;
    const dst = regionById[e.to]!;
    const key = `${e.from}->${e.to}`;
    const edgeId = `arch-edge:${key}`;
    const isSameCol = src.col === dst.col;
    const isBackEdge = dst.col < src.col;
    const ratio = maxWeight > 1 ? (e.weight - 1) / (maxWeight - 1) : 0.4;
    const strokeWidth = Number((1.15 + ratio * 1.35).toFixed(2));

    let path: string;
    let mid: { x: number; y: number };

    if (isSameCol) {
      const srcAbove = src.y <= dst.y;
      const x1 = Math.round(src.x + src.width / 2);
      const y1 = srcAbove ? src.y + src.height : src.y;
      const x2 = Math.round(dst.x + dst.width / 2);
      const y2 = srcAbove ? dst.y : dst.y + dst.height;
      const bowX = src.col === 0 ? src.x - 24 : src.x + src.width + 24;
      const cy1 = Math.round(y1 + (y2 - y1) * 0.28);
      const cy2 = Math.round(y1 + (y2 - y1) * 0.72);
      path = `M ${x1} ${y1} C ${bowX} ${cy1}, ${bowX} ${cy2}, ${x2} ${y2}`;
      mid = cubicMidpoint(x1, y1, bowX, cy1, bowX, cy2, x2, y2);
    } else if (isBackEdge) {
      const x1 = src.x;
      const y1 = Math.round(src.y + 24);
      const x2 = dst.x + dst.width;
      const y2 = Math.round(dst.y + 24);
      const liftY = Math.min(src.y, dst.y) - 34;
      path = `M ${x1} ${y1} C ${x1 - 36} ${liftY}, ${x2 + 36} ${liftY}, ${x2} ${y2}`;
      mid = cubicMidpoint(x1, y1, x1 - 36, liftY, x2 + 36, liftY, x2, y2);
    } else {
      const colSpan = dst.col - src.col;
      const x1 = src.x + src.width;
      const y1 = Math.round(src.y + Math.min(44, src.height / 2));
      const x2 = dst.x;
      const y2 = Math.round(dst.y + Math.min(44, dst.height / 2));
      if (colSpan > 1) {
        // Gentle vertical arch over/under intermediate columns so long skip edges stay distinct
        const archOffset = src.row === 0 ? -34 : 34;
        const dx = Math.round((x2 - x1) * 0.36);
        const cy1 = y1 + archOffset;
        const cy2 = y2 + archOffset;
        path = `M ${x1} ${y1} C ${x1 + dx} ${cy1}, ${x2 - dx} ${cy2}, ${x2} ${y2}`;
        mid = cubicMidpoint(x1, y1, x1 + dx, cy1, x2 - dx, cy2, x2, y2);
      } else {
        const dx = Math.max(38, Math.round((x2 - x1) * 0.46));
        path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        mid = cubicMidpoint(x1, y1, x1 + dx, y1, x2 - dx, y2, x2, y2);
      }
    }

    positionedDomainEdges.push({
      id: edgeId,
      from: e.from,
      to: e.to,
      weight: e.weight,
      path,
      midX: mid.x,
      midY: mid.y,
      strokeWidth,
      isBackEdge,
      isSameCol,
      isPrimary: primarySet.has(key),
    });

    connectedSets.get(e.from)!.add(e.to);
    connectedSets.get(e.to)!.add(e.from);
    edgeIdSets.get(e.from)!.add(edgeId);
    edgeIdSets.get(e.to)!.add(edgeId);
  }

  // Build Work-Node Flow, Queued & Shared-File Collision Edges (only when work nodes are rendered in 'unified' lens)
  const posById = new Map<string, PositionedNode>(positionedNodes.map((p) => [p.node.id, p]));
  const workEdges: LayoutEdge[] = [];

  if (lens === 'unified') {
    for (const child of positionedNodes) {
      for (const pid of child.node.parentIds) {
        const parent = posById.get(pid);
        if (!parent || pid === child.node.id) continue;
        const geom = buildSmartWorkEdgePath(parent, child);
        const isQueuedEdge =
          child.node.status === 'queued' &&
          Boolean(
            child.node.waitsFor &&
              parent.node.title
                .toLowerCase()
                .includes(child.node.waitsFor.toLowerCase().slice(0, 12))
          );
        const edgeKey = `${parent.node.id}->${child.node.id}`;
        workEdges.push({
          id: `edge:${edgeKey}`,
          fromId: parent.node.id,
          toId: child.node.id,
          kind: isQueuedEdge ? 'queued' : 'flow',
          label: isQueuedEdge ? 'waits' : undefined,
          ...geom,
          userAdded: userEdgeKeys.has(edgeKey),
        });
      }
    }

    // Shared-file collision arcs (e.g. cli.py)
    const pairSeen = new Set<string>();
    let sharedCount = 0;
    const addSharedArc = (idA: string, idB: string, filePath: string) => {
      if (sharedCount >= 4) return;
      const a = posById.get(idA);
      const b = posById.get(idB);
      if (!a || !b || idA === idB) return;
      if (isSettledStatus(a.node.status) || isSettledStatus(b.node.status)) return;
      if (a.node.parentIds.includes(b.node.id) || b.node.parentIds.includes(a.node.id)) return;
      const key = idA < idB ? `${idA}<>${idB}` : `${idB}<>${idA}`;
      if (pairSeen.has(key)) return;
      pairSeen.add(key);
      sharedCount += 1;
      const arc = buildSharedFileArc(a, b);
      const baseName = filePath.split('/').pop() || filePath;
      workEdges.push({
        id: `shared:${key}`,
        fromId: idA,
        toId: idB,
        kind: 'shared_file',
        label: baseName,
        ...arc,
      });
    };

    for (const c of explicitCouplings) {
      if (c.sharedFiles.length > 0) addSharedArc(c.fromId, c.toId, c.sharedFiles[0]);
    }

    const fileOwners = new Map<string, string[]>();
    for (const p of positionedNodes) {
      if (isSettledStatus(p.node.status)) continue;
      const candidateFiles = new Set<string>(p.node.files.map((f) => f.path));
      if (p.node.sharedFile) candidateFiles.add(p.node.sharedFile);
      for (const fp of candidateFiles) {
        const list = fileOwners.get(fp) ?? [];
        if (!list.includes(p.node.id)) list.push(p.node.id);
        fileOwners.set(fp, list);
      }
    }
    for (const [fp, owners] of fileOwners.entries()) {
      if (owners.length < 2) continue;
      for (let i = 0; i < owners.length; i += 1) {
        for (let j = i + 1; j < owners.length; j += 1) {
          addSharedArc(owners[i], owners[j], fp);
        }
      }
    }
  }

  // Overall bounds covering all architectural regions + any custom-dragged work nodes
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of regions) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  for (const p of positionedNodes) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.width);
    maxY = Math.max(maxY, p.y + p.height);
  }

  const resolvedMinX = Number.isFinite(minX) ? minX - 24 : 0;
  const resolvedMinY = Number.isFinite(minY) ? minY - 36 : 0;
  const resolvedMaxX = Number.isFinite(maxX) ? maxX + 24 : DOMAIN_COMPACT_W;
  const resolvedMaxY = Number.isFinite(maxY) ? maxY + 36 : DOMAIN_COMPACT_H;

  const connectedDomainsById: Record<string, ReadonlySet<string>> = {};
  const domainEdgeIdsByDomainId: Record<string, ReadonlySet<string>> = {};
  for (const d of domains) {
    connectedDomainsById[d.id] = connectedSets.get(d.id)!;
    domainEdgeIdsByDomainId[d.id] = edgeIdSets.get(d.id)!;
  }

  // Suppress unused helper lint if colIndexMap unused
  void colIndexMap;

  return {
    lens,
    regions,
    regionById,
    domainEdges: positionedDomainEdges,
    nodes: positionedNodes,
    edges: workEdges,
    domainIdByWorkNodeId,
    connectedDomainsById,
    domainEdgeIdsByDomainId,
    bounds: {
      minX: resolvedMinX,
      minY: resolvedMinY,
      maxX: resolvedMaxX,
      maxY: resolvedMaxY,
      width: Math.max(DOMAIN_COMPACT_W, resolvedMaxX - resolvedMinX),
      height: Math.max(DOMAIN_COMPACT_H, resolvedMaxY - resolvedMinY),
    },
  };
}
