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

export interface UnifiedDomainRegion {
  domain: CapabilityNode;
  col: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** True for an area drawn as a box around its steps; false for a one-line label. */
  isExpanded: boolean;
  /** Every step that belongs to this area, including steps shown inside a manual group. */
  workNodeIds: string[];
  activeCount: number;
  needsYouCount: number;
  redCount: number;
  provenCount: number;
}

/** A chat that is over, from RAT or another app: one line in the area it changed. */
export interface PastChat {
  key: string;
  node: WorkNode;
}

export interface PastChatRow extends PastChat {
  x: number;
  y: number;
  width: number;
}

/** A manual group the user made. Expanded groups get their own box on the canvas. */
export interface UnifiedGroupInput {
  id: string;
  nodeIds: readonly string[];
  collapsed?: boolean;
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
  regions: UnifiedDomainRegion[];
  regionById: Record<string, UnifiedDomainRegion>;
  domainEdges: UnifiedDomainEdge[];
  nodes: PositionedNode[];
  edges: LayoutEdge[];
  /** Every past chat, each once. */
  pastRows: PastChatRow[];
  /** The box around the past chats that changed no file. */
  loosePast: { x: number; y: number; width: number; height: number; count: number } | null;
  domainIdByWorkNodeId: Record<string, string>;
  connectedDomainsById: Record<string, ReadonlySet<string>>;
  domainEdgeIdsByDomainId: Record<string, ReadonlySet<string>>;
  bounds: GraphBounds;
}

/** One-line label for an area nobody is working in. */
export const QUIET_AREA_W = 196;
export const QUIET_AREA_H = 34;
const AREA_HEADER_H = 40;
const AREA_PAD_X = 16;
const AREA_PAD_BOTTOM = 32;
// Same padding as computeCanvasGroupFrames, so a group's frame fills exactly the space kept for it.
const GROUP_PAD_X = 22;
const GROUP_PAD_TOP = 46;
const GROUP_PAD_BOTTOM = 32;
const INNER_GAP_X = 52;
// Leaves room for the "+N shelved" badge and shared-file pills without clipping card borders.
const INNER_GAP_Y = 48;
const COL_GAP = 72;
const ROW_GAP = 26;
const SHELF_GAP = 12;
const SHELF_MARGIN_TOP = 44;
const SHELF_MIN_WIDTH = 820;
const CANVAS_PAD = 40;
const MAX_CALM_EDGES = 9;
export const PAST_ROW_H = 22;
const PAST_GAP_TOP = 14; // between the cards and the past chats of one area
const PAST_PAD_BOTTOM = 12;
const MAX_SHARED_LINKS = 6;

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

/** The area of steps that belong to no single one: they changed no file, or files outside every area. */
export const WHOLE_PROJECT = '_whole';

/**
 * Deterministically assigns each WorkNode to its primary CapabilityNode domain
 * using touched files, sharedFile hints, capability chat links, and parent inheritance.
 */
export function assignWorkNodesToDomains(
  workNodes: readonly WorkNode[],
  domains: readonly CapabilityNode[],
  /** Put a chat that changed no known file in some area anyway. */
  guess = true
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

  if (!guess) return result;

  // Pass 3: fallback to 'map' (if present) or first domain so no work node is ever orphaned
  const fallbackDom = [WHOLE_PROJECT, 'map'].find((id) => domainIdSet.has(id)) ?? domains[0].id;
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

interface InnerLayout {
  width: number;
  height: number;
  offsets: Map<string, NodePosition>;
}

/**
 * Lays out the steps inside one box: linked steps run left to right by depth,
 * steps without a link in this box fill a short grid underneath.
 */
export function layoutStepsInBox(members: readonly WorkNode[]): InnerLayout {
  const offsets = new Map<string, NodePosition>();
  if (members.length === 0) return { width: 0, height: 0, offsets };

  const byId = new Map(members.map((m) => [m.id, m]));
  const hasChild = new Set<string>();
  const parentsOf = new Map<string, string[]>();
  for (const m of members) {
    const parents = m.parentIds.filter((pid) => pid !== m.id && byId.has(pid));
    parentsOf.set(m.id, parents);
    for (const pid of parents) hasChild.add(pid);
  }

  const depth = new Map<string, number>();
  const depthOf = (id: string, trail: ReadonlySet<string>): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (trail.has(id)) return 0; // a cycle in saved data must not hang the canvas
    const next = new Set(trail).add(id);
    let d = 0;
    for (const pid of parentsOf.get(id) ?? []) d = Math.max(d, depthOf(pid, next) + 1);
    depth.set(id, d);
    return d;
  };

  const linked = members.filter((m) => hasChild.has(m.id) || parentsOf.get(m.id)!.length > 0);
  const loose = members.filter((m) => !hasChild.has(m.id) && parentsOf.get(m.id)!.length === 0);

  const stepX = NODE_WIDTH + INNER_GAP_X;
  const stepY = NODE_HEIGHT + INNER_GAP_Y;
  let cols = 0;
  let rows = 0;

  const columns = new Map<number, WorkNode[]>();
  for (const m of linked) {
    const d = depthOf(m.id, new Set());
    columns.set(d, [...(columns.get(d) ?? []), m]);
  }
  const rowOf = new Map<string, number>();
  for (const d of [...columns.keys()].sort((a, b) => a - b)) {
    const list = columns.get(d)!;
    // Keep each step level with its parents so lines stay short and rarely cross.
    const pull = (m: WorkNode) => {
      const parentRows = parentsOf.get(m.id)!.map((pid) => rowOf.get(pid) ?? 0);
      return parentRows.length ? parentRows.reduce((x, y) => x + y, 0) / parentRows.length : 0;
    };
    const ordered = list
      .map((m) => ({ m, pull: pull(m) }))
      .sort((a, b) => a.pull - b.pull || a.m.createdOrder - b.m.createdOrder);
    ordered.forEach(({ m }, row) => {
      rowOf.set(m.id, row);
      offsets.set(m.id, { x: d * stepX, y: row * stepY });
    });
    cols = Math.max(cols, d + 1);
    rows = Math.max(rows, ordered.length);
  }

  if (loose.length > 0) {
    const wanted = loose.length <= 3 ? 1 : loose.length <= 8 ? 2 : 3;
    const gridCols = Math.min(loose.length, Math.max(cols, wanted));
    loose.forEach((m, i) => {
      offsets.set(m.id, {
        x: (i % gridCols) * stepX,
        y: (rows + Math.floor(i / gridCols)) * stepY,
      });
    });
    cols = Math.max(cols, gridCols);
    rows += Math.ceil(loose.length / gridCols);
  }

  return {
    width: cols * NODE_WIDTH + (cols - 1) * INNER_GAP_X,
    height: rows * NODE_HEIGHT + (rows - 1) * INNER_GAP_Y,
    offsets,
  };
}

/** How many columns a list of past chats takes, next to `cardCols` columns of cards. */
function pastColumns(count: number, cardCols: number): number {
  return Math.min(count, Math.max(cardCols, count <= 8 ? 1 : count <= 24 ? 2 : 3));
}

const columnsWidth = (cols: number): number => cols * NODE_WIDTH + Math.max(0, cols - 1) * INNER_GAP_X;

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

/** Joins points with straight runs and softly rounded corners. */
function roundedPath(points: ReadonlyArray<readonly [number, number]>, radius = 8): string {
  const [first, ...rest] = points;
  let d = `M ${first[0]} ${first[1]}`;
  rest.forEach(([x, y], i) => {
    const [px, py] = i === 0 ? first : rest[i - 1];
    const next = rest[i + 1];
    if (!next) {
      d += ` L ${x} ${y}`;
      return;
    }
    const inLen = Math.hypot(x - px, y - py);
    const outLen = Math.hypot(next[0] - x, next[1] - y);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    if (r < 1) {
      d += ` L ${x} ${y}`;
      return;
    }
    const before = [x - ((x - px) / inLen) * r, y - ((y - py) / inLen) * r];
    const after = [x + ((next[0] - x) / outLen) * r, y + ((next[1] - y) / outLen) * r];
    d += ` L ${before[0]} ${before[1]} Q ${x} ${y} ${after[0]} ${after[1]}`;
  });
  return d;
}

/**
 * Links two steps that edit the same file. The line runs in the gaps between cards,
 * so neither it nor its label covers a step.
 */
export function buildSharedFileArc(
  a: PositionedNode,
  b: PositionedNode
): { x1: number; y1: number; x2: number; y2: number; path: string; midX: number; midY: number } {
  const gapY = Math.round(INNER_GAP_Y / 2);
  const gapX = Math.round(INNER_GAP_X / 2);
  const upper = a.y <= b.y ? a : b;
  const lower = a.y <= b.y ? b : a;
  const upperX = Math.round(upper.x + upper.width / 2);
  const lowerX = Math.round(lower.x + lower.width / 2);
  const laneY = lower.y - gapY;
  let points: Array<readonly [number, number]>;

  if (lower.y - upper.y < upper.height) {
    // Side by side: over the top of both
    const y = Math.min(upper.y, lower.y) - gapY;
    points = [[upperX, upper.y], [upperX, y], [lowerX, y], [lowerX, lower.y]];
  } else if (lower.y - (upper.y + upper.height) <= INNER_GAP_Y + 8) {
    // One row apart: through the gap between the rows
    points =
      Math.abs(upperX - lowerX) < 4
        ? [[upperX, upper.y + upper.height], [lowerX, lower.y]]
        : [[upperX, upper.y + upper.height], [upperX, laneY], [lowerX, laneY], [lowerX, lower.y]];
  } else {
    // Further apart: down the gap beside the upper card, then along the row above the lower one
    const goRight = lowerX >= upperX;
    const sideX = goRight ? upper.x + upper.width : upper.x;
    const laneX = goRight ? sideX + gapX : sideX - gapX;
    const y = Math.round(upper.y + upper.height * 0.75);
    points = [[sideX, y], [laneX, y], [laneX, laneY], [lowerX, laneY], [lowerX, lower.y]];
  }

  // Label sits on the longest run
  let mid: readonly [number, number] = points[0];
  let longest = -1;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const horizontalBonus = y0 === y1 ? 1000 : 0; // a label reads best on a flat run
    const len = Math.hypot(x1 - x0, y1 - y0) + horizontalBonus;
    if (len > longest) {
      longest = len;
      mid = [Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2)];
    }
  }
  const [sx, sy] = points[0];
  const [ex, ey] = points[points.length - 1];
  return { x1: sx, y1: sy, x2: ex, y2: ey, path: roundedPath(points), midX: mid[0], midY: mid[1] };
}

/**
 * Places a repo's areas and its work steps on ONE canvas.
 *
 * - An area somebody is working in is a box around its steps.
 * - An area without work is a one-line label, so work keeps the space.
 * - A manual group is its own box, next to the area most of its steps belong to.
 * - Labels that nothing imports sit in a row under everything else.
 */
export function computeUnifiedGraphLayout(params: {
  domains: readonly CapabilityNode[];
  domainEdges: readonly CapabilityEdge[];
  workNodes: readonly WorkNode[];
  pastChats?: readonly PastChat[];
  groups?: readonly UnifiedGroupInput[];
  customPositions?: Readonly<Record<string, NodePosition>>;
  userEdgeKeys?: ReadonlySet<string>;
  explicitCouplings?: readonly BoardCouplingRecord[];
}): UnifiedGraphLayout {
  const {
    domains,
    domainEdges: rawDomainEdges,
    workNodes,
    pastChats = [],
    groups = [],
    customPositions = {},
    userEdgeKeys = new Set<string>(),
    explicitCouplings = [],
  } = params;

  if (domains.length === 0 && pastChats.length === 0) {
    return {
      pastRows: [],
      loosePast: null,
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
        maxX: QUIET_AREA_W,
        maxY: QUIET_AREA_H,
        width: QUIET_AREA_W,
        height: QUIET_AREA_H,
      },
    };
  }

  const domainIdByWorkNodeId = assignWorkNodesToDomains(workNodes, domains);
  const byCreation = (a: WorkNode, b: WorkNode) =>
    a.createdOrder - b.createdOrder || a.id.localeCompare(b.id);
  const orderedWork = [...workNodes].sort(byCreation);

  const groupIdByNode = new Map<string, string>();
  for (const g of groups) {
    if (g.collapsed) continue;
    for (const id of g.nodeIds) if (!groupIdByNode.has(id)) groupIdByNode.set(id, g.id);
  }

  const allByDomain = new Map<string, WorkNode[]>(domains.map((d) => [d.id, []]));
  const ownByDomain = new Map<string, WorkNode[]>(domains.map((d) => [d.id, []]));
  const byGroup = new Map<string, WorkNode[]>();
  for (const wn of orderedWork) {
    const domId = domainIdByWorkNodeId[wn.id];
    allByDomain.get(domId)?.push(wn);
    const gid = groupIdByNode.get(wn.id);
    if (gid) byGroup.set(gid, [...(byGroup.get(gid) ?? []), wn]);
    else ownByDomain.get(domId)?.push(wn);
  }

  const pastArea = assignWorkNodesToDomains(pastChats.map((p) => p.node), domains, false);
  const pastByDomain = new Map<string, PastChat[]>(domains.map((d) => [d.id, []]));
  const loose: PastChat[] = [];
  for (const p of [...pastChats].sort((a, b) => a.node.updatedMinutesAgo - b.node.updatedMinutesAgo)) {
    (pastByDomain.get(pastArea[p.node.id]) ?? loose).push(p);
  }

  const domainIds = new Set(domains.map((d) => d.id));
  const linkedDomains = new Set<string>();
  for (const e of rawDomainEdges) {
    if (e.from === e.to || !domainIds.has(e.from) || !domainIds.has(e.to)) continue;
    linkedDomains.add(e.from);
    linkedDomains.add(e.to);
  }

  const { colById, backEdgeKeys } = assignDomainColumns(domains, rawDomainEdges);
  const hasImports = linkedDomains.size > 0;

  interface Box {
    domain: CapabilityNode | null;
    members: WorkNode[];
    past: PastChat[];
    pastCols: number;
    inner: InnerLayout;
    width: number;
    height: number;
    col: number;
    rank: number;
    label: string;
  }
  const boxes: Box[] = [];
  const shelf: CapabilityNode[] = [];

  for (const d of domains) {
    const members = ownByDomain.get(d.id)!;
    const past = pastByDomain.get(d.id)!;
    if (members.length === 0 && past.length === 0 && !linkedDomains.has(d.id)) {
      shelf.push(d);
      continue;
    }
    const inner = layoutStepsInBox(members);
    const hasWork = members.length > 0;
    const pastCols = pastColumns(past.length, Math.round((inner.width + INNER_GAP_X) / (NODE_WIDTH + INNER_GAP_X)));
    const pastHeight = Math.ceil(past.length / Math.max(1, pastCols)) * PAST_ROW_H;
    boxes.push({
      domain: d,
      members,
      past,
      pastCols,
      inner,
      width: hasWork || past.length > 0 ? Math.max(inner.width, columnsWidth(pastCols)) + AREA_PAD_X * 2 : QUIET_AREA_W,
      height:
        past.length > 0
          ? AREA_HEADER_H + inner.height + (hasWork ? PAST_GAP_TOP : 0) + pastHeight + PAST_PAD_BOTTOM
          : hasWork
            ? AREA_HEADER_H + inner.height + AREA_PAD_BOTTOM
            : QUIET_AREA_H,
      col: colById.get(d.id) ?? 0,
      rank: RAT_PREFERRED_ROW_ORDER[d.id] ?? (hasWork ? 0 : 1),
      label: d.label,
    });
  }
  for (const [gid, members] of byGroup) {
    const votes = new Map<number, number>();
    for (const m of members) {
      const c = hasImports ? (colById.get(domainIdByWorkNodeId[m.id]) ?? 0) : 0;
      votes.set(c, (votes.get(c) ?? 0) + 1);
    }
    const col = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    const inner = layoutStepsInBox(members);
    boxes.push({
      domain: null,
      members,
      past: [],
      pastCols: 0,
      inner,
      width: inner.width + GROUP_PAD_X * 2,
      height: GROUP_PAD_TOP + inner.height + GROUP_PAD_BOTTOM,
      col,
      rank: -1,
      label: gid,
    });
  }

  if (!hasImports) {
    // No left-to-right order without import data: side by side, two in a row while that is enough to fill the screen
    const perRow = boxes.length <= 4 ? 2 : 3;
    boxes.forEach((b, i) => {
      b.col = i % perRow;
    });
  }

  const columns = [...new Set(boxes.map((b) => b.col))]
    .sort((a, b) => a - b)
    .map((c) =>
      boxes
        .filter((b) => b.col === c)
        .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label))
    );
  const heightOf = (list: readonly Box[]) =>
    list.reduce((sum, b) => sum + b.height, 0) + Math.max(0, list.length - 1) * ROW_GAP;
  const mainHeight = Math.max(0, ...columns.map(heightOf));

  const regions: UnifiedDomainRegion[] = [];
  const regionById: Record<string, UnifiedDomainRegion> = {};
  const positionedNodes: PositionedNode[] = [];
  const pastRows: PastChatRow[] = [];
  const placePast = (past: readonly PastChat[], cols: number, x: number, y: number) => {
    const perCol = Math.ceil(past.length / Math.max(1, cols)); // newest first, down each column
    past.forEach((p, i) => {
      const at = { x: x + Math.floor(i / perCol) * (NODE_WIDTH + INNER_GAP_X), y: y + (i % perCol) * PAST_ROW_H };
      pastRows.push({ ...p, ...at, width: NODE_WIDTH });
    });
  };

  const workIds = new Set(workNodes.map((n) => n.id));
  const incomingWork = new Set<string>();
  const outgoingWork = new Set<string>();
  for (const wn of workNodes) {
    for (const pid of wn.parentIds) {
      if (pid !== wn.id && workIds.has(pid)) {
        incomingWork.add(wn.id);
        outgoingWork.add(pid);
      }
    }
  }

  const addRegion = (
    domain: CapabilityNode,
    col: number,
    row: number,
    rect: { x: number; y: number; width: number; height: number },
    isExpanded: boolean
  ) => {
    const all = allByDomain.get(domain.id)!;
    const region: UnifiedDomainRegion = {
      domain,
      col,
      row,
      ...rect,
      isExpanded,
      workNodeIds: all.map((m) => m.id),
      activeCount: all.filter((m) => !isSettledStatus(m.status)).length,
      needsYouCount: all.filter((m) => m.status === 'needs_you').length,
      redCount: all.filter((m) => m.status === 'red').length,
      provenCount: all.filter((m) => isSettledStatus(m.status)).length,
    };
    regions.push(region);
    regionById[domain.id] = region;
  };

  let cursorX = CANVAS_PAD;
  columns.forEach((list, cIdx) => {
    const colW = Math.max(...list.map((b) => b.width));
    let cursorY = CANVAS_PAD + Math.round((mainHeight - heightOf(list)) / 2);
    list.forEach((box, rIdx) => {
      const x = cursorX;
      const y = cursorY;
      if (box.domain) {
        addRegion(
          box.domain,
          cIdx,
          rIdx,
          { x, y, width: box.width, height: box.height },
          box.members.length > 0 || box.past.length > 0
        );
        const below = box.members.length > 0 ? box.inner.height + PAST_GAP_TOP : 0;
        placePast(box.past, box.pastCols, x + AREA_PAD_X, y + AREA_HEADER_H + below);
      }
      const padX = box.domain ? AREA_PAD_X : GROUP_PAD_X;
      const padTop = box.domain ? AREA_HEADER_H : GROUP_PAD_TOP;
      for (const wn of box.members) {
        const offset = box.inner.offsets.get(wn.id)!;
        const custom = customPositions[wn.id];
        positionedNodes.push({
          node: wn,
          depth: cIdx,
          x: custom ? custom.x : x + padX + offset.x,
          y: custom ? custom.y : y + padTop + offset.y,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          hasIncoming: incomingWork.has(wn.id),
          hasOutgoing: outgoingWork.has(wn.id),
        });
      }
      cursorY += box.height + ROW_GAP;
    });
    cursorX += colW + COL_GAP;
  });

  if (shelf.length > 0) {
    const mainWidth = columns.length > 0 ? cursorX - COL_GAP - CANVAS_PAD : 0;
    const perRow = Math.max(
      1,
      Math.floor(
        (Math.max(mainWidth, SHELF_MIN_WIDTH) + SHELF_GAP) / (QUIET_AREA_W + SHELF_GAP)
      )
    );
    const top = CANVAS_PAD + (columns.length > 0 ? mainHeight + SHELF_MARGIN_TOP : 0);
    shelf.forEach((d, i) => {
      addRegion(
        d,
        i % perRow,
        columns.length + Math.floor(i / perRow),
        {
          x: CANVAS_PAD + (i % perRow) * (QUIET_AREA_W + SHELF_GAP),
          y: top + Math.floor(i / perRow) * (QUIET_AREA_H + SHELF_GAP),
          width: QUIET_AREA_W,
          height: QUIET_AREA_H,
        },
        false
      );
    });
  }

  let loosePast: UnifiedGraphLayout['loosePast'] = null;
  if (loose.length > 0) {
    const cols = Math.min(loose.length, loose.length <= 8 ? 1 : loose.length <= 24 ? 3 : 4);
    const below = Math.max(CANVAS_PAD - SHELF_MARGIN_TOP, ...regions.map((r) => r.y + r.height));
    loosePast = {
      x: CANVAS_PAD,
      y: below + SHELF_MARGIN_TOP,
      width: columnsWidth(cols) + AREA_PAD_X * 2,
      height: AREA_HEADER_H + Math.ceil(loose.length / cols) * PAST_ROW_H + PAST_PAD_BOTTOM,
      count: loose.length,
    };
    placePast(loose, cols, loosePast.x + AREA_PAD_X, loosePast.y + AREA_HEADER_H);
  }

  // Build Architectural AST Edges between domain regions
  const validDomainEdges = rawDomainEdges.filter(
    (e) => e.from !== e.to && Boolean(regionById[e.from]) && Boolean(regionById[e.to])
  );
  const maxWeight = Math.max(1, ...validDomainEdges.map((e) => e.weight));
  const sortedValidDomainEdges = [...validDomainEdges].sort(
    (a, b) => b.weight - a.weight || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)
  );

  // Resting view: only the strongest imports into the next column, so no line crosses a label.
  // Hover or select an area to see all of its imports.
  const primarySet = new Set<string>();
  const outPrimaryCount = new Map<string, number>();
  for (const e of sortedValidDomainEdges) {
    const src = regionById[e.from];
    const dst = regionById[e.to];
    if (!src || !dst) continue;
    const key = `${e.from}->${e.to}`;
    const isBack = dst.col < src.col || backEdgeKeys.has(key);
    const outC = outPrimaryCount.get(e.from) ?? 0;
    if (!isBack && dst.col === src.col + 1 && outC < 2 && primarySet.size < MAX_CALM_EDGES) {
      primarySet.add(key);
      outPrimaryCount.set(e.from, outC + 1);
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
      const y1 = Math.round(src.y + Math.min(24, src.height / 2));
      const x2 = dst.x + dst.width;
      const y2 = Math.round(dst.y + Math.min(24, dst.height / 2));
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

  // Work edges: flow, queued and shared-file collisions
  const posById = new Map<string, PositionedNode>(positionedNodes.map((p) => [p.node.id, p]));
  const workEdges: LayoutEdge[] = [];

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

  // Steps editing the same file are linked in a chain with one label per file.
  // Linking every pair stacks the same label on the same gap.
  const fileOwners = new Map<string, Set<string>>();
  const addOwner = (file: string, id: string) => {
    const p = posById.get(id);
    if (!file || !p || isSettledStatus(p.node.status)) return;
    fileOwners.set(file, (fileOwners.get(file) ?? new Set()).add(id));
  };
  for (const c of explicitCouplings) {
    if (c.sharedFiles.length === 0) continue;
    addOwner(c.sharedFiles[0], c.fromId);
    addOwner(c.sharedFiles[0], c.toId);
  }
  for (const p of positionedNodes) {
    if (p.node.sharedFile) addOwner(p.node.sharedFile, p.node.id);
    for (const f of p.node.files) addOwner(f.path, p.node.id);
  }

  const linkedPairs = new Set<string>();
  for (const [file, ids] of fileOwners) {
    const owners = [...ids]
      .map((id) => posById.get(id)!)
      .sort((a, b) => a.y - b.y || a.x - b.x || a.node.id.localeCompare(b.node.id));
    let labelled = false;
    for (let i = 1; i < owners.length && linkedPairs.size < MAX_SHARED_LINKS; i += 1) {
      const a = owners[i - 1];
      const b = owners[i];
      if (a.node.parentIds.includes(b.node.id) || b.node.parentIds.includes(a.node.id)) continue;
      const key = [a.node.id, b.node.id].sort().join('<>');
      if (linkedPairs.has(key)) continue;
      linkedPairs.add(key);
      workEdges.push({
        id: `shared:${key}`,
        fromId: a.node.id,
        toId: b.node.id,
        kind: 'shared_file',
        label: file.split('/').pop() || file,
        labelHidden: labelled,
        ...buildSharedFileArc(a, b),
      });
      labelled = true;
    }
  }

  // Labelled links are drawn last, so no other line runs over a label
  const isLabelled = (e: LayoutEdge) => e.kind === 'shared_file' && !e.labelHidden;
  workEdges.sort((a, b) => Number(isLabelled(a)) - Number(isLabelled(b)));

  // Overall bounds covering all architectural regions + any custom-dragged work nodes
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of loosePast ? [...regions, loosePast] : regions) {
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
  const resolvedMaxX = Number.isFinite(maxX) ? maxX + 24 : QUIET_AREA_W;
  const resolvedMaxY = Number.isFinite(maxY) ? maxY + 36 : QUIET_AREA_H;

  const connectedDomainsById: Record<string, ReadonlySet<string>> = {};
  const domainEdgeIdsByDomainId: Record<string, ReadonlySet<string>> = {};
  for (const d of domains) {
    connectedDomainsById[d.id] = connectedSets.get(d.id)!;
    domainEdgeIdsByDomainId[d.id] = edgeIdSets.get(d.id)!;
  }

  return {
    regions,
    regionById,
    domainEdges: positionedDomainEdges,
    nodes: positionedNodes,
    edges: workEdges,
    pastRows,
    loosePast,
    domainIdByWorkNodeId,
    connectedDomainsById,
    domainEdgeIdsByDomainId,
    bounds: {
      minX: resolvedMinX,
      minY: resolvedMinY,
      maxX: resolvedMaxX,
      maxY: resolvedMaxY,
      width: Math.max(QUIET_AREA_W, resolvedMaxX - resolvedMinX),
      height: Math.max(QUIET_AREA_H, resolvedMaxY - resolvedMinY),
    },
  };
}
