import {
  emptyCounts,
  extractWaitsFor,
  normalizeCounts,
  sumCounts,
  type LineCounts,
  type LineData,
  type LineJob,
  type Step,
} from './line';
import type { GraphBounds } from './graphLayout';
import type { WorkspaceConversation, WorkspaceProject } from './workspaceStore';

export const NODE_WIDTH = 248;
export const NODE_HEIGHT = 92;
export const RANK_STEP_X = 316;
export const ROW_STEP_Y = 128;

export type WorkNodeStatus =
  | 'running'
  | 'queued'
  | 'needs_you'
  | 'red'
  | 'proven'
  | 'done';

export interface TouchedFileStat {
  path: string;
  added?: number;
  removed?: number;
}

export interface QuickActionOption {
  key: '1' | '2' | '0';
  label: string;
  prompt: string;
}

export interface RawLogEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  agent?: string;
}

export interface WorkNode {
  id: string;
  repoId: string;
  parentIds: string[];
  title: string;
  summary: string;
  status: WorkNodeStatus;
  step: Step;
  agent: string;
  files: TouchedFileStat[];
  waitsFor?: string;
  sharedFile?: string;
  needsYouQuestion?: string;
  quickActions?: QuickActionOption[];
  diff?: string;
  rawInput?: string;
  rawLog?: RawLogEntry[];
  conversationId?: string;
  updatedMinutesAgo: number;
  createdOrder: number;
}

export interface RepoWorkGraph {
  repoId: string;
  counts: LineCounts;
  nodes: WorkNode[];
}

export interface WorkGraphWorkspaceData {
  source: 'live' | 'sample';
  repos: RepoWorkGraph[];
  totalCounts: LineCounts;
}

export interface BoardTaskRecord {
  id?: string;
  title?: string;
  goal?: string;
  status?: string;
  agent?: string;
  summary?: string;
  files?: string[];
  parent_id?: string;
}

export interface BoardProjectPayload {
  available?: boolean;
  project?: string;
  tasks?: BoardTaskRecord[];
  active?: BoardTaskRecord[];
  done?: BoardTaskRecord[];
}

export interface WorkNodePatch {
  title?: string;
  summary?: string;
  status?: WorkNodeStatus;
  step?: Step;
  needsYouQuestion?: string | null;
  conversationId?: string;
  files?: TouchedFileStat[];
  parentIds?: string[];
  updatedMinutesAgo?: number;
}

export interface CustomEdge {
  fromId: string;
  toId: string;
}

export interface NodePosition {
  x: number;
  y: number;
}

/**
 * 3 since the work graph got a version of its own. Version 2 is two different shapes: the chat relation overlay
 * before 7844d2b (addedChats, confirmedEdges, ...; workspaceStore keeps it aside as legacyChatRelationOverlay) and
 * the first work graph overlay (addedNodes, ...), which normalizeWorkGraphOverlay reads and returns as version 3.
 */
export const WORK_GRAPH_OVERLAY_VERSION = 3;

export interface WorkGraphOverlay {
  version: typeof WORK_GRAPH_OVERLAY_VERSION;
  /** When the user last changed it (App stamps it); decides which copy wins when two devices disagree. */
  updatedAt?: string;
  addedNodes: WorkNode[];
  addedEdges: CustomEdge[];
  nodePatches: Record<string, WorkNodePatch>;
  positions: Record<string, NodePosition>;
}

export interface PositionedNode {
  node: WorkNode;
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
  hasIncoming: boolean;
  hasOutgoing: boolean;
}

export interface LayoutEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: 'flow' | 'shared_file';
  label?: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  path: string;
}

export interface DagLayoutResult {
  nodes: PositionedNode[];
  edges: LayoutEdge[];
  bounds: GraphBounds;
}

export interface WaitingNodeItem {
  repoId: string;
  node: WorkNode;
}

export const WORK_STEPS: readonly Step[] = ['do', 'rules', 'check', 'prove', 'you'] as const;

export const WORK_STEP_LABELS: Record<Step, string> = {
  do: 'Do',
  rules: 'Rules',
  check: 'Check',
  prove: 'Prove',
  you: 'You',
};

export function createEmptyWorkGraphOverlay(): WorkGraphOverlay {
  return {
    version: WORK_GRAPH_OVERLAY_VERSION,
    addedNodes: [],
    addedEdges: [],
    nodePatches: {},
    positions: {},
  };
}

export function hasWorkGraphOverlayChanges(overlay?: WorkGraphOverlay | null): boolean {
  if (!overlay) return false;
  return (
    overlay.addedNodes.length > 0 ||
    overlay.addedEdges.length > 0 ||
    Object.keys(overlay.nodePatches).length > 0 ||
    Object.keys(overlay.positions).length > 0
  );
}

const WORK_NODE_STATUSES = new Set<WorkNodeStatus>(['running', 'queued', 'needs_you', 'red', 'proven', 'done']);

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function normalizeFiles(v: unknown): TouchedFileStat[] | null {
  if (!Array.isArray(v)) return null;
  return v
    .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === 'object' && typeof (f as { path?: unknown }).path === 'string')
    .map((f) => ({
      path: f.path as string,
      ...(typeof f.added === 'number' && Number.isFinite(f.added) ? { added: f.added } : {}),
      ...(typeof f.removed === 'number' && Number.isFinite(f.removed) ? { removed: f.removed } : {}),
    }));
}

/** A saved patch with only the fields that have the right type; a wrong one used to reach the view and crash it. */
function normalizePatch(raw: unknown): WorkNodePatch | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const out: WorkNodePatch = {};
  if (typeof p.title === 'string') out.title = p.title;
  if (typeof p.summary === 'string') out.summary = p.summary;
  if (typeof p.status === 'string' && WORK_NODE_STATUSES.has(p.status as WorkNodeStatus)) out.status = p.status as WorkNodeStatus;
  if (typeof p.step === 'string' && (WORK_STEPS as readonly string[]).includes(p.step)) out.step = p.step as Step;
  if (p.needsYouQuestion === null || typeof p.needsYouQuestion === 'string') out.needsYouQuestion = p.needsYouQuestion;
  if (typeof p.conversationId === 'string') out.conversationId = p.conversationId;
  const files = normalizeFiles(p.files);
  if (files) out.files = files;
  if (isStringArray(p.parentIds)) out.parentIds = [...p.parentIds];
  if (typeof p.updatedMinutesAgo === 'number' && Number.isFinite(p.updatedMinutesAgo)) out.updatedMinutesAgo = p.updatedMinutesAgo;
  return Object.keys(out).length > 0 ? out : null;
}

export function normalizeWorkGraphOverlay(raw: unknown): WorkGraphOverlay | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== WORK_GRAPH_OVERLAY_VERSION && obj.version !== 2) return null;
  // Version 2 is also the pre-7844d2b chat relation overlay, which is not a work graph overlay. The interim version 2
  // work graph overlay has the same fields as version 3 and is read as one.
  if (obj.version === 2 && !('addedNodes' in obj) && ('addedChats' in obj || 'confirmedEdges' in obj)) return null;

  const addedNodes: WorkNode[] = [];
  if (Array.isArray(obj.addedNodes)) {
    obj.addedNodes.forEach((n, i) => {
      if (!n || typeof n !== 'object') return;
      const rec = n as Record<string, unknown>;
      if (typeof rec.id !== 'string' || typeof rec.repoId !== 'string' || typeof rec.title !== 'string') return;
      if (!isStringArray(rec.parentIds)) return;
      // Fill what buildWorkGraphWorkspace and the view read unconditionally (files.map, files.reduce).
      addedNodes.push({
        ...(rec as unknown as WorkNode),
        parentIds: [...rec.parentIds],
        summary: typeof rec.summary === 'string' ? rec.summary : '',
        status: WORK_NODE_STATUSES.has(rec.status as WorkNodeStatus) ? (rec.status as WorkNodeStatus) : 'queued',
        step: (WORK_STEPS as readonly unknown[]).includes(rec.step) ? (rec.step as Step) : 'do',
        agent: typeof rec.agent === 'string' ? rec.agent : 'claude',
        files: normalizeFiles(rec.files) ?? [],
        updatedMinutesAgo:
          typeof rec.updatedMinutesAgo === 'number' && Number.isFinite(rec.updatedMinutesAgo) ? rec.updatedMinutesAgo : 0,
        createdOrder: typeof rec.createdOrder === 'number' && Number.isFinite(rec.createdOrder) ? rec.createdOrder : i,
      });
    });
  }

  const addedEdges: CustomEdge[] = Array.isArray(obj.addedEdges)
    ? obj.addedEdges
        .filter((e): e is CustomEdge => {
          if (!e || typeof e !== 'object') return false;
          const rec = e as Record<string, unknown>;
          return typeof rec.fromId === 'string' && typeof rec.toId === 'string';
        })
        .map((e) => ({ fromId: e.fromId, toId: e.toId }))
    : [];

  const nodePatches: Record<string, WorkNodePatch> = {};
  if (obj.nodePatches && typeof obj.nodePatches === 'object' && !Array.isArray(obj.nodePatches)) {
    for (const [key, val] of Object.entries(obj.nodePatches as Record<string, unknown>)) {
      const patch = normalizePatch(val);
      if (patch && key !== '__proto__') nodePatches[key] = patch;
    }
  }

  const positions: Record<string, NodePosition> = {};
  if (obj.positions && typeof obj.positions === 'object' && !Array.isArray(obj.positions)) {
    for (const [key, val] of Object.entries(obj.positions as Record<string, unknown>)) {
      if (
        key !== '__proto__' &&
        val &&
        typeof val === 'object' &&
        typeof (val as NodePosition).x === 'number' &&
        Number.isFinite((val as NodePosition).x) &&
        typeof (val as NodePosition).y === 'number' &&
        Number.isFinite((val as NodePosition).y)
      ) {
        positions[key] = {
          x: Math.round((val as NodePosition).x),
          y: Math.round((val as NodePosition).y),
        };
      }
    }
  }

  return {
    version: WORK_GRAPH_OVERLAY_VERSION,
    ...(typeof obj.updatedAt === 'string' && obj.updatedAt ? { updatedAt: obj.updatedAt } : {}),
    addedNodes,
    addedEdges,
    nodePatches,
    positions,
  };
}

// ---------------------------------------------------------------------------
// Clean Auto-Titling & Distillation (Even for 100+ Line Pastes)
// ---------------------------------------------------------------------------

const FILLER_PREFIX_RE =
  /^(?:user|assistant|chatgpt|claude|gemini|system|prompt|response|reply)\s*:\s*$/i;
const CHATTY_LINE_RE =
  /^(?:sure[!.,]?|certainly[!.,]?|of course[!.,]?|great question[!.,]?|here(?:'s| is)|let me |i can help|hope this helps|happy to help|thanks[!.,]?|okay[,!.]?|dưới đây là|chắc chắn rồi)/i;
const DECISION_MARKER_RE =
  /^(?:#{1,4}\s*)?(?:\*{1,2})?(?:DECISION(?:\s*\([^)]*\))?|CHỐT(?:\s*\([^)]*\))?|SUMMARY|TAKEAWAY|GOAL|TASK)(?:\*{1,2})?\s*[:\-–—]\s*(.*)$/i;
const PASTED_TAG_RE = /^\[pasted\b[^\]]*\]\s*/i;

function cleanLineForProse(line: string): string {
  return line
    .replace(PASTED_TAG_RE, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*•]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripCodeFences(raw: string): string {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) out.push(line);
  }
  return out.join('\n');
}

/**
 * Derives a crisp 5–7 word chip title from any prompt or 100+ line paste.
 * Never produces "[pasted · N lines]".
 */
export function deriveCleanNodeTitle(rawText: string, fallback = 'New work step'): string {
  const normalized = stripCodeFences(rawText).trim();
  if (!normalized) return fallback;

  const lines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^[-=_]{3,}$/.test(l) && !FILLER_PREFIX_RE.test(l));

  if (lines.length === 0) return fallback;

  let candidate = '';

  // 1. Prefer an explicit markdown heading near the top
  for (const line of lines.slice(0, 8)) {
    if (/^#{1,3}\s+/.test(line) && !DECISION_MARKER_RE.test(line)) {
      const cleaned = cleanLineForProse(line);
      if (cleaned.length >= 4) {
        candidate = cleaned;
        break;
      }
    }
  }

  // 2. Otherwise prefer first non-filler, non-chatty meaningful line
  if (!candidate) {
    for (const line of lines) {
      const decisionMatch = DECISION_MARKER_RE.exec(line);
      if (decisionMatch) {
        const tail = cleanLineForProse(decisionMatch[1] ?? '');
        if (tail.length >= 4) {
          candidate = tail;
          break;
        }
        continue;
      }
      const cleaned = cleanLineForProse(line);
      if (cleaned.length < 4 || CHATTY_LINE_RE.test(cleaned)) continue;
      candidate = cleaned;
      break;
    }
  }

  if (!candidate) {
    candidate = cleanLineForProse(lines[0] ?? '') || fallback;
  }

  // Strip trailing sentence punctuation and cap cleanly to ~7 words / 54 chars
  const firstClause = candidate.split(/(?<=[.!?])\s+/)[0] ?? candidate;
  const words = firstClause.replace(/[.!?:;,\s]+$/, '').split(/\s+/).filter(Boolean);
  if (words.length === 0) return fallback;

  const limited = words.slice(0, 7).join(' ');
  const clipped = limited.length > 54 ? `${limited.slice(0, 51).trim()}…` : limited;
  return clipped.charAt(0).toUpperCase() + clipped.slice(1);
}

/**
 * Distills a long pasted prompt/conversation into a compact 2–4 line summary
 * stored on the node for downstream context inheritance.
 */
export function deriveDistilledSummary(rawText: string): string {
  const normalized = stripCodeFences(rawText).trim();
  if (!normalized) return '';

  const lines = normalized.split('\n');
  // Check for explicit trailing DECISION / CHỐT block first
  let markerIdx = -1;
  let inlineTail = '';
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const match = DECISION_MARKER_RE.exec(trimmed);
    if (match) {
      markerIdx = i;
      inlineTail = cleanLineForProse(match[1] ?? '');
    }
  }

  if (markerIdx >= 0) {
    const picked: string[] = [];
    if (inlineTail) picked.push(inlineTail);
    for (let i = markerIdx + 1; i < lines.length && picked.length < 4; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) {
        if (picked.length >= 2) break;
        continue;
      }
      const cleaned = cleanLineForProse(trimmed);
      if (cleaned && !CHATTY_LINE_RE.test(cleaned)) picked.push(cleaned);
    }
    if (picked.length > 0) return picked.join(' ');
  }

  const substantive = lines
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !FILLER_PREFIX_RE.test(l))
    .map(cleanLineForProse)
    .filter((l) => l.length >= 8 && !CHATTY_LINE_RE.test(l));

  if (substantive.length === 0) {
    return cleanLineForProse(normalized).slice(0, 220);
  }

  const joined = substantive.slice(0, 3).join(' ');
  return joined.length > 260 ? `${joined.slice(0, 257).trim()}…` : joined;
}

/**
 * Context handoff prompt builder for single-parent branching or multi-parent merging.
 * Prepends ONLY compact distilled outcomes and touched files from the parent lineage —
 * strictly NEVER raw transcripts or full pasted inputs.
 */
export function buildWorkNodeHandoffPrompt(params: {
  repoId: string;
  prompt: string;
  parents: readonly WorkNode[];
}): string {
  const { repoId, prompt, parents } = params;
  const cleanPrompt = prompt.trim();
  if (parents.length === 0) {
    return `[${repoId}] ${cleanPrompt}`;
  }

  const header =
    parents.length > 1
      ? `Merged branch context (${repoId}, ${parents.length} parents):`
      : `Inherited context (${repoId}):`;

  const blocks = parents.map((parent) => {
    const distilled = parent.summary.trim().slice(0, 280);
    const files =
      parent.files.length > 0
        ? `\n  Files: ${parent.files.map((f) => formatFileStat(f)).join(', ')}`
        : '';
    return `- ${parent.title} (${parent.status})\n  ${distilled}${files}`;
  });

  return `${header}\n${blocks.join('\n')}\n\nNext step:\n${cleanPrompt}`;
}

// ---------------------------------------------------------------------------
// Cycle Detection & Edge Linking
// ---------------------------------------------------------------------------

/**
 * Returns true if adding directed edge fromId -> toId would form a cycle.
 */
export function wouldCreateCycle(
  nodes: readonly WorkNode[],
  fromId: string,
  toId: string
): boolean {
  if (fromId === toId) return true;
  // Build parent -> children adjacency map
  const childrenById = new Map<string, string[]>();
  for (const n of nodes) {
    for (const pid of n.parentIds) {
      const list = childrenById.get(pid) ?? [];
      list.push(n.id);
      childrenById.set(pid, list);
    }
  }
  // If `fromId` is reachable starting from `toId`, adding fromId -> toId creates a cycle
  const visited = new Set<string>();
  const queue: string[] = [toId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (curr === fromId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    const kids = childrenById.get(curr) ?? [];
    for (const k of kids) {
      if (!visited.has(k)) queue.push(k);
    }
  }
  return false;
}

export function linkNodesInOverlay(
  overlay: WorkGraphOverlay,
  nodes: readonly WorkNode[],
  fromId: string,
  toId: string
): { ok: boolean; overlay: WorkGraphOverlay; reason?: string } {
  if (fromId === toId) {
    return { ok: false, overlay, reason: 'Cannot connect a node to itself.' };
  }
  const target = nodes.find((n) => n.id === toId);
  if (!target) {
    return { ok: false, overlay, reason: 'Target node not found.' };
  }
  if (target.parentIds.includes(fromId)) {
    return { ok: false, overlay, reason: 'Nodes are already connected.' };
  }
  if (wouldCreateCycle(nodes, fromId, toId)) {
    return { ok: false, overlay, reason: 'Connection rejected: would create a cycle.' };
  }

  return {
    ok: true,
    overlay: {
      ...overlay,
      addedEdges: [...overlay.addedEdges, { fromId, toId }],
    },
  };
}

// ---------------------------------------------------------------------------
// Left-to-Right 2D DAG Auto-Layout (Sugiyama Rank + Barycenter + Zero Overlap)
// ---------------------------------------------------------------------------

export function buildBezierPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): string {
  const dx = Math.abs(x2 - x1);
  const offset = Math.max(56, Math.min(110, Math.round(dx * 0.42)));
  return `M ${x1},${y1} C ${x1 + offset},${y1} ${x2 - offset},${y2} ${x2},${y2}`;
}

export function computeDagLayout(
  nodes: readonly WorkNode[],
  customPositions: Readonly<Record<string, NodePosition>> = {}
): DagLayoutResult {
  if (nodes.length === 0) {
    return {
      nodes: [],
      edges: [],
      bounds: {
        minX: 0,
        minY: 0,
        maxX: NODE_WIDTH,
        maxY: NODE_HEIGHT,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      },
    };
  }

  const byId = new Map<string, WorkNode>(nodes.map((n) => [n.id, n]));
  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();

  const resolveDepth = (id: string): number => {
    const cached = depthMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    const node = byId.get(id);
    if (!node) return 0;

    visiting.add(id);
    let maxParentDepth = -1;
    for (const pid of node.parentIds) {
      if (pid === id || !byId.has(pid) || visiting.has(pid)) continue;
      maxParentDepth = Math.max(maxParentDepth, resolveDepth(pid));
    }
    visiting.delete(id);

    const depth = maxParentDepth + 1;
    depthMemo.set(id, depth);
    return depth;
  };

  for (const n of nodes) resolveDepth(n.id);

  // Group nodes by depth column
  const columns = new Map<number, WorkNode[]>();
  for (const n of nodes) {
    const d = depthMemo.get(n.id) ?? 0;
    const list = columns.get(d) ?? [];
    list.push(n);
    columns.set(d, list);
  }

  const sortedDepths = Array.from(columns.keys()).sort((a, b) => a - b);
  const autoY = new Map<string, number>();

  for (const depth of sortedDepths) {
    const col = columns.get(depth) ?? [];
    if (depth === 0) {
      col.sort((a, b) => a.createdOrder - b.createdOrder || a.id.localeCompare(b.id));
      const totalH = (col.length - 1) * ROW_STEP_Y;
      col.forEach((n, idx) => {
        autoY.set(n.id, Math.round(idx * ROW_STEP_Y - totalH / 2));
      });
    } else {
      // Compute barycenter desired Y from visible parents
      const desired = col.map((n) => {
        const parentYs = n.parentIds
          .map((pid) => autoY.get(pid))
          .filter((y): y is number => y !== undefined);
        const avgY =
          parentYs.length > 0
            ? parentYs.reduce((sum, y) => sum + y, 0) / parentYs.length
            : 0;
        return { node: n, desiredY: avgY };
      });

      desired.sort(
        (a, b) =>
          a.desiredY - b.desiredY ||
          a.node.createdOrder - b.node.createdOrder ||
          a.node.id.localeCompare(b.node.id)
      );

      // Center column around the mean of desired Y values, then enforce strict min spacing
      const meanDesired =
        desired.reduce((s, item) => s + item.desiredY, 0) / Math.max(1, desired.length);
      const startY = meanDesired - ((desired.length - 1) * ROW_STEP_Y) / 2;

      const placed: number[] = [];
      for (let i = 0; i < desired.length; i += 1) {
        let y = Math.round(desired.length === 1 ? desired[0].desiredY : startY + i * ROW_STEP_Y);
        if (i > 0 && y < placed[i - 1] + ROW_STEP_Y) {
          y = placed[i - 1] + ROW_STEP_Y;
        }
        placed.push(y);
      }

      // Re-center placed column around meanDesired if collision push shifted it down
      if (placed.length > 1) {
        const midPlaced = (placed[0] + placed[placed.length - 1]) / 2;
        const shift = Math.round(meanDesired - midPlaced);
        for (let i = 0; i < placed.length; i += 1) {
          placed[i] += shift;
        }
      }

      desired.forEach((item, idx) => {
        autoY.set(item.node.id, placed[idx]);
      });
    }
  }

  // Normalize auto-layout Y so the top-most auto node starts at y = 64
  const autoYValues = nodes.map((n) => autoY.get(n.id) ?? 0);
  const minAutoY = autoYValues.length > 0 ? Math.min(...autoYValues) : 0;
  const shiftY = 64 - minAutoY;

  const incomingSet = new Set<string>();
  const outgoingSet = new Set<string>();
  for (const n of nodes) {
    for (const pid of n.parentIds) {
      if (byId.has(pid) && pid !== n.id) {
        incomingSet.add(n.id);
        outgoingSet.add(pid);
      }
    }
  }

  const positioned: PositionedNode[] = nodes.map((n) => {
    const d = depthMemo.get(n.id) ?? 0;
    const custom = customPositions[n.id];
    return {
      node: n,
      depth: d,
      x: custom ? custom.x : d * RANK_STEP_X + 64,
      y: custom ? custom.y : (autoY.get(n.id) ?? 0) + shiftY,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      hasIncoming: incomingSet.has(n.id),
      hasOutgoing: outgoingSet.has(n.id),
    };
  });

  const posById = new Map<string, PositionedNode>(positioned.map((p) => [p.node.id, p]));

  // Directed parent -> child cubic Bezier edges
  const edges: LayoutEdge[] = [];
  for (const child of positioned) {
    for (const pid of child.node.parentIds) {
      const parent = posById.get(pid);
      if (!parent || pid === child.node.id) continue;
      const x1 = parent.x + parent.width;
      const y1 = parent.y + Math.round(parent.height / 2);
      const x2 = child.x;
      const y2 = child.y + Math.round(child.height / 2);
      edges.push({
        id: `edge:${parent.node.id}->${child.node.id}`,
        fromId: parent.node.id,
        toId: child.node.id,
        kind: 'flow',
        x1,
        y1,
        x2,
        y2,
        path: buildBezierPath(x1, y1, x2, y2),
      });
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of positioned) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.width);
    maxY = Math.max(maxY, p.y + p.height);
  }

  const resolvedMinX = Number.isFinite(minX) ? minX : 0;
  const resolvedMinY = Number.isFinite(minY) ? minY : 0;
  const resolvedMaxX = Number.isFinite(maxX) ? maxX : NODE_WIDTH;
  const resolvedMaxY = Number.isFinite(maxY) ? maxY : NODE_HEIGHT;

  return {
    nodes: positioned,
    edges,
    bounds: {
      minX: resolvedMinX,
      minY: resolvedMinY,
      maxX: resolvedMaxX,
      maxY: resolvedMaxY,
      width: Math.max(NODE_WIDTH, resolvedMaxX - resolvedMinX),
      height: Math.max(NODE_HEIGHT, resolvedMaxY - resolvedMinY),
    },
  };
}

/**
 * Computes active lineage (ancestors + descendants + connecting edges) for selected node IDs.
 */
export function computeLineageSet(
  nodes: readonly WorkNode[],
  edges: readonly LayoutEdge[],
  selectedIds: readonly string[]
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const nodeIds = new Set<string>(selectedIds);
  const edgeIds = new Set<string>();
  if (selectedIds.length === 0) return { nodeIds, edgeIds };

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const childrenById = new Map<string, string[]>();
  for (const n of nodes) {
    for (const pid of n.parentIds) {
      const list = childrenById.get(pid) ?? [];
      list.push(n.id);
      childrenById.set(pid, list);
    }
  }

  // Walk ancestors
  const upQueue = [...selectedIds];
  while (upQueue.length > 0) {
    const curr = upQueue.shift()!;
    const n = byId.get(curr);
    if (!n) continue;
    for (const pid of n.parentIds) {
      if (byId.has(pid) && !nodeIds.has(pid)) {
        nodeIds.add(pid);
        upQueue.push(pid);
      }
    }
  }

  // Walk descendants
  const downQueue = [...selectedIds];
  const visitedDown = new Set<string>(selectedIds);
  while (downQueue.length > 0) {
    const curr = downQueue.shift()!;
    for (const cid of childrenById.get(curr) ?? []) {
      nodeIds.add(cid);
      if (!visitedDown.has(cid)) {
        visitedDown.add(cid);
        downQueue.push(cid);
      }
    }
  }

  for (const e of edges) {
    if (nodeIds.has(e.fromId) && nodeIds.has(e.toId)) {
      edgeIds.add(e.id);
    }
  }

  return { nodeIds, edgeIds };
}

// ---------------------------------------------------------------------------
// Formatting Helpers
// ---------------------------------------------------------------------------

export function formatFileStat(file: TouchedFileStat): string {
  const parts: string[] = [file.path];
  if (typeof file.added === 'number' || typeof file.removed === 'number') {
    const a = typeof file.added === 'number' ? `+${file.added}` : '';
    const r = typeof file.removed === 'number' ? `−${file.removed}` : '';
    const diff = [a, r].filter(Boolean).join(' ');
    if (diff) parts.push(diff);
  }
  return parts.join(' ');
}

export function formatNodeEvidence(node: WorkNode): string {
  if (node.status === 'needs_you') {
    return node.sharedFile ? `Needs answer · shared ${node.sharedFile}` : 'Waiting for your answer';
  }
  if (node.waitsFor) {
    return `waits for ${node.waitsFor}`;
  }
  if (node.sharedFile) {
    return `shared ${node.sharedFile}`;
  }
  const totalAdded = node.files.reduce((s, f) => s + (f.added ?? 0), 0);
  const totalRemoved = node.files.reduce((s, f) => s + (f.removed ?? 0), 0);
  const prefix =
    node.status === 'proven'
      ? 'Proven'
      : node.status === 'done'
        ? 'Done'
        : node.status === 'red'
          ? 'Red check'
          : node.status === 'queued'
            ? 'Queued'
            : 'Running';

  if (node.files.length > 0) {
    const fileLabel = `${node.files.length} ${node.files.length === 1 ? 'file' : 'files'}`;
    if (totalAdded > 0 || totalRemoved > 0) {
      return `${prefix} · ${fileLabel} +${totalAdded} −${totalRemoved}`;
    }
    return `${prefix} · ${node.files[0].path}`;
  }
  return `${prefix} · ${formatShortAge(node.updatedMinutesAgo)}`;
}

export function formatShortAge(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe === 0) return 'now';
  if (safe < 60) return `${safe}m`;
  const hours = Math.floor(safe / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

// ---------------------------------------------------------------------------
// Overlay Mutations
// ---------------------------------------------------------------------------

export function addWorkNodeInOverlay(
  overlay: WorkGraphOverlay,
  node: WorkNode,
  position?: NodePosition
): WorkGraphOverlay {
  return {
    ...overlay,
    addedNodes: [...overlay.addedNodes, node],
    positions: position
      ? { ...overlay.positions, [node.id]: { x: Math.round(position.x), y: Math.round(position.y) } }
      : overlay.positions,
  };
}

export function patchWorkNodeInOverlay(
  overlay: WorkGraphOverlay,
  nodeId: string,
  patch: WorkNodePatch
): WorkGraphOverlay {
  return {
    ...overlay,
    nodePatches: {
      ...overlay.nodePatches,
      [nodeId]: {
        ...(overlay.nodePatches[nodeId] ?? {}),
        ...patch,
      },
    },
  };
}

export function setNodePositionInOverlay(
  overlay: WorkGraphOverlay,
  nodeId: string,
  pos: NodePosition
): WorkGraphOverlay {
  return {
    ...overlay,
    positions: {
      ...overlay.positions,
      [nodeId]: { x: Math.round(pos.x), y: Math.round(pos.y) },
    },
  };
}

export function clearRepoPositionsInOverlay(
  overlay: WorkGraphOverlay,
  repoNodeIds: readonly string[]
): WorkGraphOverlay {
  const toClear = new Set(repoNodeIds);
  const nextPositions: Record<string, NodePosition> = {};
  for (const [id, pos] of Object.entries(overlay.positions)) {
    if (!toClear.has(id)) nextPositions[id] = pos;
  }
  return {
    ...overlay,
    positions: nextPositions,
  };
}

// ---------------------------------------------------------------------------
// Live Data Ingestion + Overlay Application
// ---------------------------------------------------------------------------

function extractSharedFileFromRelation(relation?: string): string | undefined {
  if (!relation) return undefined;
  const touched = /(?:also touched|imports|touches|edits|shared)\s+([\w./-]+\.[a-z0-9]+)/i.exec(
    relation
  );
  return touched?.[1];
}

function mapLineJobToWorkNode(
  job: LineJob,
  index: number,
  boardFiles?: readonly string[],
  conversation?: WorkspaceConversation
): WorkNode {
  const isFinished = job.state === 'finished';
  const noteLower = (job.note || '').toLowerCase();
  const isProven = isFinished && noteLower.includes('proven');
  const isRed = !isFinished && (noteLower.includes('red') || noteLower.includes('fix 1'));
  const status: WorkNodeStatus =
    job.state === 'needs_you'
      ? 'needs_you'
      : job.state === 'queued'
        ? 'queued'
        : isProven
          ? 'proven'
          : isFinished
            ? 'done'
            : isRed
              ? 'red'
              : 'running';

  const waitsFor = extractWaitsFor(job) ?? undefined;
  const sharedFile = extractSharedFileFromRelation(job.relation);
  const files: TouchedFileStat[] = (boardFiles ?? []).map((p) => ({ path: p }));
  if (sharedFile && !files.some((f) => f.path === sharedFile)) {
    files.push({ path: sharedFile });
  }

  return {
    id: job.id,
    repoId: job.project,
    parentIds: [],
    title: job.title,
    summary: job.summary || job.note || 'Working in repository.',
    status,
    step: job.step,
    agent: job.agent || 'claude',
    files,
    waitsFor,
    sharedFile,
    needsYouQuestion: job.question,
    quickActions:
      status === 'needs_you'
        ? [
            { key: '1', label: 'Option 1', prompt: '1' },
            { key: '2', label: 'Option 2', prompt: '2' },
            { key: '0', label: 'Go on until proven', prompt: '0' },
          ]
        : undefined,
    conversationId: conversation?.id,
    rawLog: conversation?.messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      agent: m.execution?.agent,
    })),
    updatedMinutesAgo: job.minutes,
    createdOrder: index,
  };
}

function detectIntraRepoSharedFiles(nodes: WorkNode[]): WorkNode[] {
  const active = nodes.filter(
    (n) => n.status !== 'proven' && n.status !== 'done'
  );
  if (active.length < 2) return nodes;

  const owners = new Map<string, string[]>();
  for (const n of active) {
    for (const f of n.files) {
      const list = owners.get(f.path) ?? [];
      list.push(n.id);
      owners.set(f.path, list);
    }
  }

  return nodes.map((n) => {
    if (n.sharedFile || n.status === 'proven' || n.status === 'done') return n;
    for (const f of n.files) {
      if ((owners.get(f.path)?.length ?? 0) > 1) {
        return { ...n, sharedFile: f.path };
      }
    }
    return n;
  });
}

export function buildWorkGraphWorkspace(params: {
  sampleRepos: readonly RepoWorkGraph[];
  lineData: LineData;
  boardPayloads?: readonly BoardProjectPayload[];
  conversations?: readonly WorkspaceConversation[];
  projects?: readonly WorkspaceProject[];
  liveAvailable: boolean;
  overlay?: WorkGraphOverlay | null;
}): WorkGraphWorkspaceData {
  const {
    sampleRepos,
    lineData,
    boardPayloads = [],
    conversations = [],
    projects = [],
    liveAvailable,
    overlay,
  } = params;

  const activeOverlay = overlay ?? createEmptyWorkGraphOverlay();
  const hasLiveJobs = lineData.projects.some((p) => (p.jobs?.length ?? 0) > 0);
  const hasLiveBoardTasks = boardPayloads.some(
    (b) =>
      (b.tasks?.length ?? 0) + (b.active?.length ?? 0) + (b.done?.length ?? 0) > 0
  );
  const useLive =
    liveAvailable && lineData.projects.length > 0 && (hasLiveJobs || hasLiveBoardTasks);

  let baseRepos: RepoWorkGraph[];
  if (useLive) {
    const boardByProject = new Map<string, BoardProjectPayload>();
    for (const bp of boardPayloads) {
      if (bp.project) boardByProject.set(bp.project, bp);
    }
    const projectNameById = new Map<string, string>(projects.map((p) => [p.id, p.name]));

    baseRepos = lineData.projects.map((lp) => {
      const board = boardByProject.get(lp.project);
      const boardTasks = [
        ...(board?.tasks ?? []),
        ...(board?.active ?? []),
        ...(board?.done ?? []),
      ];
      const boardByTitle = new Map<string, BoardTaskRecord>();
      for (const t of boardTasks) {
        const key = (t.title || t.goal || '').trim().toLowerCase();
        if (key && !boardByTitle.has(key)) boardByTitle.set(key, t);
      }

      const nodes: WorkNode[] = lp.jobs.map((job, idx) => {
        const boardMatch = boardByTitle.get(job.title.trim().toLowerCase());
        const convMatch = conversations.find(
          (c) =>
            !c.archived &&
            (c.id === job.id ||
              (job.title.trim() !== '' && c.title.toLowerCase().includes(job.title.toLowerCase())))
        );
        return mapLineJobToWorkNode(job, idx, boardMatch?.files, convMatch);
      });

      // Link queued jobs directly downstream of the job they wait for
      const byTitleLower = new Map(nodes.map((n) => [n.title.toLowerCase(), n.id]));
      for (const n of nodes) {
        if (n.waitsFor) {
          const parentId = byTitleLower.get(n.waitsFor.toLowerCase());
          if (parentId && parentId !== n.id && !n.parentIds.includes(parentId)) {
            n.parentIds.push(parentId);
          }
        }
      }

      // Ingest substantive local conversations matching this repo
      const mappedConvIds = new Set(
        nodes.map((n) => n.conversationId).filter((id): id is string => Boolean(id))
      );
      for (const conv of conversations) {
        if (conv.archived || conv.messages.length === 0 || mappedConvIds.has(conv.id)) continue;
        const projName = projectNameById.get(conv.projectId) ?? '';
        const matchesRepo =
          projName.toLowerCase() === lp.project.toLowerCase() ||
          conv.title.toLowerCase().startsWith(`[${lp.project.toLowerCase()}]`);
        if (!matchesRepo) continue;
        const lastAssistant = [...conv.messages].reverse().find((m) => m.role === 'assistant');
        const isStreaming = conv.messages.some((m) => m.streaming);
        const status: WorkNodeStatus = isStreaming
          ? 'running'
          : lastAssistant?.error
            ? 'red'
            : lastAssistant
              ? 'done'
              : 'queued';

        nodes.push({
          id: `conv-node-${conv.id}`,
          repoId: lp.project,
          parentIds: [],
          title: deriveCleanNodeTitle(conv.title.replace(/^\[[^\]]+\]\s*/, '')),
          summary: deriveDistilledSummary(
            lastAssistant?.content || conv.messages[0]?.content || 'Conversation work step.'
          ),
          status,
          step: status === 'done' ? 'you' : 'do',
          agent: lastAssistant?.execution?.agent || 'claude',
          files: [],
          conversationId: conv.id,
          rawInput: conv.messages[0]?.content,
          rawLog: conv.messages.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            agent: m.execution?.agent,
          })),
          updatedMinutesAgo: 1,
          createdOrder: nodes.length,
        });
      }

      return {
        repoId: lp.project,
        counts: normalizeCounts(lp.counts),
        nodes,
      };
    });
  } else {
    baseRepos = sampleRepos.map((repo) => ({
      repoId: repo.repoId,
      counts: normalizeCounts(repo.counts),
      nodes: repo.nodes.map((n) => ({
        ...n,
        parentIds: [...n.parentIds],
        files: n.files.map((f) => ({ ...f })),
      })),
    }));
  }

  const repoMap = new Map<string, RepoWorkGraph>(baseRepos.map((r) => [r.repoId, r]));

  for (const added of activeOverlay.addedNodes) {
    let repo = repoMap.get(added.repoId);
    if (!repo) {
      repo = { repoId: added.repoId, counts: emptyCounts(), nodes: [] };
      repoMap.set(added.repoId, repo);
      baseRepos.push(repo);
    }
    if (!repo.nodes.some((n) => n.id === added.id)) {
      repo.nodes.push({
        ...added,
        parentIds: [...added.parentIds],
        files: added.files.map((f) => ({ ...f })),
      });
    }
  }

  const finalRepos = baseRepos.map((repo) => {
    const patchedNodes: WorkNode[] = repo.nodes.map((node) => {
      const patch = activeOverlay.nodePatches[node.id];
      const base = patch
        ? {
            ...node,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.step !== undefined ? { step: patch.step } : {}),
            ...(patch.needsYouQuestion !== undefined
              ? { needsYouQuestion: patch.needsYouQuestion ?? undefined }
              : {}),
            ...(patch.conversationId !== undefined
              ? { conversationId: patch.conversationId }
              : {}),
            ...(patch.files !== undefined ? { files: patch.files } : {}),
            ...(patch.parentIds !== undefined ? { parentIds: [...patch.parentIds] } : {}),
            ...(patch.updatedMinutesAgo !== undefined
              ? { updatedMinutesAgo: patch.updatedMinutesAgo }
              : {}),
          }
        : node;

      // Apply user-wired port-to-port edges cleanly
      const extraParents = activeOverlay.addedEdges
        .filter((e) => e.toId === base.id)
        .map((e) => e.fromId);
      if (extraParents.length === 0) return base;
      return {
        ...base,
        parentIds: Array.from(new Set([...base.parentIds, ...extraParents])),
      };
    });

    return {
      ...repo,
      nodes: detectIntraRepoSharedFiles(patchedNodes),
    };
  });

  const totalCounts = sumCounts(
    finalRepos.map((r) => ({ project: r.repoId, counts: r.counts, jobs: [] }))
  );

  return {
    source: useLive ? 'live' : 'sample',
    repos: finalRepos,
    totalCounts,
  };
}

export function getWaitingNodesAcrossRepos(
  workspace: WorkGraphWorkspaceData
): WaitingNodeItem[] {
  const items: WaitingNodeItem[] = [];
  for (const repo of workspace.repos) {
    for (const node of repo.nodes) {
      if (node.status === 'needs_you') {
        items.push({ repoId: repo.repoId, node });
      }
    }
  }
  return items.sort((a, b) => b.node.updatedMinutesAgo - a.node.updatedMinutesAgo);
}
