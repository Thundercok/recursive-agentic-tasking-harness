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
import { WAITING_NOTE } from './repoTurn';
import { isUntangleChat } from './untangle';
import type { WorkspaceConversation, WorkspaceProject } from './workspaceStore';

export interface GraphBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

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
  | 'done'
  | 'pinned';

export interface TouchedFileStat {
  path: string;
  added?: number;
  removed?: number;
}

export interface QuickActionOption {
  /** '1' and up for the answers the chat offers; '0' lets it go on by itself. */
  key: string;
  label: string;
  prompt: string;
  /** The answer the agent would take. */
  recommended?: boolean;
}

export interface RawLogEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  agent?: string;
  diff?: string;
  tokens?: number | null;
  checkPassed?: boolean | null;
  /** RAT wrote it itself (went on after a cap, moved to a stronger model); `detail` is why. */
  by?: 'rat';
  detail?: string;
}

export interface WorkNode {
  /** A project's own chat before anything was said in it: there is nothing it could be done with. */
  untouched?: boolean;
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
  /** The steps its last turn went through, as RAT logged them: do, rules, check, fix, check, prove. */
  loopPath?: string[];
  needsYouQuestion?: string;
  offersGoOnOrder?: boolean;
  quickActions?: QuickActionOption[];
  diff?: string;
  rawInput?: string;
  rawLog?: RawLogEntry[];
  /** `rawLog` is the desk's copy of the turn under way, not the chat. */
  logIsCopy?: boolean;
  conversationId?: string;
  isCollapsedStack?: boolean;
  stackedNodeIds?: string[];
  /** True when ingested from archived/shelved backend slices (?archived=1). */
  archived?: boolean;
  /** The app the chat was held in, when that was not RAT: it can be read here, not answered. */
  source?: 'claude' | 'antigravity';
  /** The chat that opened this one for a part of its job. */
  openedBy?: string;
  /** Named agent identity, when the line sent one. */
  agentId?: string;
  agentName?: string;
  agentRole?: 'coordinator' | 'worker' | 'teammate';
  agentActivity?: string;
  /** What a chat that is not working yet waits for, in RAT's words. */
  queueNote?: string;
  /** Optional canonical archive key when materialized from an external archive entry. */
  archiveKey?: string;
  /** A RAT chat's log as an archive key ("rat_state:sessions/…/<chat>.jsonl"), from the line: what Delete trashes. */
  transcriptKey?: string;
  /** More transcripts of the same chat, which Delete moves with it. */
  transcriptAlsoKeys?: string[];
  updatedMinutesAgo: number;
  createdOrder: number;
}

export interface RepoWorkGraph {
  /** The project's own chat. It is not one of `nodes`: those are the chats inside it. */
  home?: WorkNode;
  repoId: string;
  counts: LineCounts;
  nodes: WorkNode[];
}

export interface WorkGraphWorkspaceData {
  source: 'live' | 'sample';
  repos: RepoWorkGraph[];
  totalCounts: LineCounts;
}

export interface BoardSessionRecord {
  id: string;
  title: string;
  agent: string;
  /** `stopped`: a token cap cut the run off before its answer. */
  status: 'running' | 'queued' | 'needs_you' | 'failed' | 'stopped' | 'proven' | 'done';
  loopPath?: string[];
  activeNode?: string;
  queueRank?: number;
  queuedBehindId?: string;
  touchedFiles?: string[];
  importedFiles?: string[];
  settled?: string;
  needsYouQuestion?: string;
  needsYouOptions?: string[];
  needsYouRecommended?: number | null;
  offersGoOnOrder?: boolean;
  updatedAtMinutesAgo?: number;
  archived?: boolean;
}

export interface BoardCouplingRecord {
  fromId: string;
  toId: string;
  kind: string;
  sharedFiles: string[];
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
  windowHours?: number;
  sessions?: BoardSessionRecord[];
  couplings?: BoardCouplingRecord[];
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

export type ItemVisibility = 'active' | 'shelved';
export type ItemWorkStatus = 'open' | 'paused' | 'done' | 'abandoned';
export type ArchiveTier = 'foreground' | 'ghost' | 'deep_background';

export interface ArchiveItemRecord {
  visibility?: ItemVisibility;
  work_status?: ItemWorkStatus;
  related_node_id?: string | null;
  repo?: string | null;
  title?: string | null;
  updated_at?: string | null;
}

export interface ArchiveStateData {
  available: boolean;
  items: Record<string, ArchiveItemRecord>;
  binnedIds: string[];
}

export interface ArchiveEntryRecord {
  key: string;
  source: string;
  id: string;
  title: string;
  visibility: ItemVisibility;
  work_status: ItemWorkStatus;
  score?: number;
  tier?: ArchiveTier;
  related_node_id?: string | null;
  repo?: string | null;
  updated_at?: string | null;
  summary?: string;
  files?: string[];
  content?: string;
  updatedMinutesAgo?: number;
}

export interface ArchiveStateMutation {
  key: string;
  visibility?: ItemVisibility;
  workStatus?: ItemWorkStatus;
  action?: 'bin' | 'unbin';
  relatedNodeId?: string | null;
  repo?: string;
  title?: string;
}

export interface ShelvedDisplayItem {
  key: string;
  kind: 'worknode' | 'archive';
  repoId: string;
  title: string;
  summary: string;
  visibility: ItemVisibility;
  workStatus: ItemWorkStatus;
  tier: ArchiveTier;
  relatedNodeId: string | null;
  files: string[];
  source: string;
  entryId: string;
  node?: WorkNode;
  content?: string;
  updatedMinutesAgo: number;
  score: number;
}

export interface BinnedDisplayItem {
  key: string;
  kind: 'worknode' | 'archive';
  repoId: string;
  title: string;
  source: string;
}

export interface RepoAntiClutterResult {
  foregroundNodes: WorkNode[];
  ghostByNodeId: Record<string, ShelvedDisplayItem[]>;
  repoGhostItems: ShelvedDisplayItem[];
  deepBackgroundItems: ShelvedDisplayItem[];
  binnedItems: BinnedDisplayItem[];
  allShelvedItems: ShelvedDisplayItem[];
}

export interface WorkspaceSearchResult {
  activeHits: WaitingNodeItem[];
  deepArchiveHits: ShelvedDisplayItem[];
}

/**
 * 3 since the work graph got a version of its own. Version 2 is two different shapes: the chat relation overlay
 * before 7844d2b (addedChats, confirmedEdges, ...; workspaceStore keeps it aside as legacyChatRelationOverlay) and
 * the first work graph overlay (addedNodes, ...), which normalizeWorkGraphOverlay reads and returns as version 3.
 */
export const WORK_GRAPH_OVERLAY_VERSION = 3;

export type CanvasGroupTone = 'stone' | 'sage' | 'amber' | 'terracotta' | 'slate';

export interface CanvasGroup {
  id: string;
  repoId: string;
  title: string;
  nodeIds: string[];
  collapsed?: boolean;
  tone?: CanvasGroupTone;
  summary?: string;
  autoGenerated?: boolean;
}

export interface WorkGraphOverlay {
  version: typeof WORK_GRAPH_OVERLAY_VERSION;
  /** When the user last changed it (App stamps it); decides which copy wins when two devices disagree. */
  updatedAt?: string;
  addedNodes: WorkNode[];
  addedEdges: CustomEdge[];
  removedEdges?: CustomEdge[];
  removedNodeIds?: string[];
  collapsedGroups?: string[][];
  /** Named visual canvas groups for organizing nodes on the 2D Work Graph. */
  groups?: CanvasGroup[];
  /** Local fallback for orthogonal visibility/work_status state when backend archive API is offline. */
  archiveItems?: Record<string, ArchiveItemRecord>;
  /** Local fallback for binned item keys when backend archive API is offline. */
  binnedKeys?: string[];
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
  kind: 'flow' | 'queued' | 'shared_file';
  label?: string;
  /** The same file is already labelled on another link of its chain. */
  labelHidden?: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  path: string;
  midX?: number;
  midY?: number;
  userAdded?: boolean;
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
    (overlay.removedEdges?.length ?? 0) > 0 ||
    (overlay.removedNodeIds?.length ?? 0) > 0 ||
    (overlay.collapsedGroups?.length ?? 0) > 0 ||
    (overlay.groups?.length ?? 0) > 0 ||
    (overlay.archiveItems ? Object.keys(overlay.archiveItems).length > 0 : false) ||
    (overlay.binnedKeys?.length ?? 0) > 0 ||
    Object.keys(overlay.nodePatches).length > 0 ||
    Object.keys(overlay.positions).length > 0
  );
}

const WORK_NODE_STATUSES = new Set<WorkNodeStatus>(['running', 'queued', 'needs_you', 'red', 'proven', 'done', 'pinned']);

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

  const removedEdges: CustomEdge[] = Array.isArray(obj.removedEdges)
    ? obj.removedEdges.filter((e): e is CustomEdge => {
        if (!e || typeof e !== 'object') return false;
        const rec = e as Record<string, unknown>;
        return typeof rec.fromId === 'string' && typeof rec.toId === 'string';
      })
    : [];

  const removedNodeIds: string[] = Array.isArray(obj.removedNodeIds)
    ? obj.removedNodeIds.filter((id): id is string => typeof id === 'string')
    : [];

  const collapsedGroups: string[][] = Array.isArray(obj.collapsedGroups)
    ? obj.collapsedGroups
        .filter((g): g is string[] => Array.isArray(g) && g.every((id) => typeof id === 'string'))
        .filter((g) => g.length >= 2)
    : [];

  const archiveItems: Record<string, ArchiveItemRecord> = {};
  if (obj.archiveItems && typeof obj.archiveItems === 'object' && !Array.isArray(obj.archiveItems)) {
    for (const [key, val] of Object.entries(obj.archiveItems as Record<string, unknown>)) {
      if (key === '__proto__' || !val || typeof val !== 'object' || Array.isArray(val)) continue;
      const rec = val as Record<string, unknown>;
      const visibility: ItemVisibility | undefined =
        rec.visibility === 'shelved' || rec.visibility === 'active' ? rec.visibility : undefined;
      const ws = rec.work_status;
      const work_status: ItemWorkStatus | undefined =
        ws === 'open' || ws === 'paused' || ws === 'done' || ws === 'abandoned' ? ws : undefined;
      archiveItems[key] = {
        ...(visibility ? { visibility } : {}),
        ...(work_status ? { work_status } : {}),
        ...(typeof rec.related_node_id === 'string' || rec.related_node_id === null
          ? { related_node_id: rec.related_node_id }
          : {}),
        ...(typeof rec.repo === 'string' || rec.repo === null ? { repo: rec.repo } : {}),
        ...(typeof rec.title === 'string' || rec.title === null ? { title: rec.title } : {}),
        ...(typeof rec.updated_at === 'string' || rec.updated_at === null
          ? { updated_at: rec.updated_at }
          : {}),
      };
    }
  }

  const binnedKeys: string[] = Array.isArray(obj.binnedKeys)
    ? Array.from(new Set(obj.binnedKeys.filter((k): k is string => typeof k === 'string' && k.length > 0)))
    : [];

  const VALID_GROUP_TONES = new Set<CanvasGroupTone>(['stone', 'sage', 'amber', 'terracotta', 'slate']);
  const groups: CanvasGroup[] = Array.isArray(obj.groups)
    ? obj.groups
        .filter((g): g is Record<string, unknown> => Boolean(g) && typeof g === 'object' && !Array.isArray(g))
        .map((g): CanvasGroup | null => {
          if (typeof g.id !== 'string' || typeof g.repoId !== 'string' || typeof g.title !== 'string') return null;
          if (!isStringArray(g.nodeIds)) return null;
          const uniqueIds = Array.from(new Set(g.nodeIds.filter((id) => id.length > 0)));
          if (uniqueIds.length === 0) return null;
          const tone =
            typeof g.tone === 'string' && VALID_GROUP_TONES.has(g.tone as CanvasGroupTone)
              ? (g.tone as CanvasGroupTone)
              : undefined;
          return {
            id: g.id,
            repoId: g.repoId,
            title: g.title.trim() || 'Group',
            nodeIds: uniqueIds,
            ...(g.collapsed === true ? { collapsed: true } : {}),
            ...(tone ? { tone } : {}),
            ...(typeof g.summary === 'string' && g.summary.trim() ? { summary: g.summary.trim() } : {}),
            ...(g.autoGenerated === true ? { autoGenerated: true } : {}),
          };
        })
        .filter((g): g is CanvasGroup => g !== null)
    : [];

  return {
    version: WORK_GRAPH_OVERLAY_VERSION,
    ...(typeof obj.updatedAt === 'string' && obj.updatedAt ? { updatedAt: obj.updatedAt } : {}),
    addedNodes,
    addedEdges,
    ...(removedEdges.length > 0 ? { removedEdges } : {}),
    ...(removedNodeIds.length > 0 ? { removedNodeIds } : {}),
    ...(collapsedGroups.length > 0 ? { collapsedGroups } : {}),
    ...(groups.length > 0 ? { groups } : {}),
    ...(Object.keys(archiveItems).length > 0 ? { archiveItems } : {}),
    ...(binnedKeys.length > 0 ? { binnedKeys } : {}),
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
 * The reply without what is meant for RAT: the line that names a new chat (rat/chat_name.py) and the question block, which
 * is shown with its answers above the message box. Also while they are half written.
 */
export function withoutNameLine(reply: string): string {
  return reply.replace(/\s*<chat-name>[^\n]*|\s*<ask>[\s\S]*?(?:<\/ask>|$)|\s*<(?:a|as|ask|c|ch|cha|chat|chat-\w*)$/g, '');
}

/** A chat's saved name, whole: the card cuts what does not fit. Only a text of several lines is made into a name. */
export function shownChatName(name: string, fallback = 'New work step'): string {
  const one = name.trim();
  return one.includes('\n') || one.length > 80 ? deriveCleanNodeTitle(one, fallback) : cleanLineForProse(one) || fallback;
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

export interface SubtaskDraft {
  title: string;
  prompt: string;
}

/**
 * Zero-token local task splitter: turns a multi-bullet/numbered/semicolon-separated
 * task or summary into 2–5 parallel child work steps ready to spawn on the DAG.
 */
export function splitTaskIntoSubtasks(rawText: string, maxTasks = 5): SubtaskDraft[] {
  const cleaned = stripCodeFences(rawText).trim();
  if (!cleaned) return [];

  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !FILLER_PREFIX_RE.test(l));

  const bulletItems = lines
    .filter((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l))
    .map((l) => cleanLineForProse(l))
    .filter((l) => l.length >= 6);

  if (bulletItems.length >= 2) {
    return bulletItems.slice(0, maxTasks).map((item) => ({
      title: deriveCleanNodeTitle(item),
      prompt: item,
    }));
  }

  // Fallback: split sentences / clauses joined by semicolons or "and" / "và"
  const clauses = cleaned
    .split(/[;\n]+|(?:\s+(?:and|also|plus|và|đồng thời)\s+)/i)
    .map((s) => cleanLineForProse(s))
    .filter((s) => s.length >= 8 && !CHATTY_LINE_RE.test(s));

  if (clauses.length >= 2) {
    return clauses.slice(0, maxTasks).map((item) => ({
      title: deriveCleanNodeTitle(item),
      prompt: item,
    }));
  }

  // Final sensible 2-step engineering split (zero tokens)
  const baseTitle = deriveCleanNodeTitle(cleaned, 'task');
  return [
    {
      title: `Implement: ${baseTitle}`.slice(0, 52),
      prompt: `Implement the core change for: ${cleaned}`,
    },
    {
      title: `Verify & test: ${baseTitle}`.slice(0, 52),
      prompt: `Add focused tests and verify the change for: ${cleaned}`,
    },
  ];
}

export function isSettledStatus(status: WorkNodeStatus): boolean {
  return status === 'proven' || status === 'done' || status === 'pinned';
}

/** What a running step is at, for somebody who does not know RAT's own names for its steps. */
const RUNNING_LABELS: Record<Exclude<Step, 'you'>, string> = {
  do: 'Working',
  rules: 'Checking the rules',
  check: 'Running the check',
  prove: 'Proving the fix',
};

/** Plain status words used on the list, chat header, planets, and inspector. */
export function statusPhrase(node: WorkNode): string {
  if (node.untouched && node.status === 'done') return 'New';
  switch (node.status) {
    case 'proven':
      return 'Proven';
    case 'done':
      return 'Done';
    case 'pinned':
      return 'Pinned';
    case 'needs_you':
      return 'Needs you';
    case 'queued':
      return 'Queued';
    case 'red':
      return node.summary.startsWith('Stopped.') ? 'Stopped' : 'Failed';
    case 'running':
      if (node.logIsCopy && node.rawLog?.at(-1)?.content === WAITING_NOTE) return 'Waiting';
      return RUNNING_LABELS[node.step === 'you' ? 'do' : node.step];
  }
}

export function formatNodeStatusLabel(node: WorkNode): string {
  const phrase = statusPhrase(node);
  if (phrase === 'New') return 'New';
  if (phrase === 'Proven') return '✓ Proven';
  if (phrase === 'Done') return '✓ Done';
  if (phrase === 'Pinned') return '◆ Note · 0 tok';
  if (phrase === 'Needs you') return '● Needs you';
  if (phrase === 'Queued') return '◌ Queued';
  if (phrase === 'Stopped') return '■ Stopped';
  if (phrase === 'Failed') return '✕ Failed';
  if (phrase === 'Waiting') return '◌ Waiting';
  return `● ${phrase}`;
}

export interface NodeCollapseResult {
  nodes: WorkNode[];
  stackToMembers: Record<string, string[]>;
}

/**
 * Finds contiguous upstream settled (`proven` | `done` | `pinned`) chains in a repo
 * so the user can collapse months of history into one stacked chip per group.
 */
export function findCollapsibleSettledGroups(nodes: readonly WorkNode[]): string[][] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const settledIds = new Set(nodes.filter((n) => isSettledStatus(n.status)).map((n) => n.id));
  if (settledIds.size < 2) return [];

  // Only consider settled nodes that have NO active/unsettled ancestors
  const hasActiveAncestor = new Map<string, boolean>();
  const visiting = new Set<string>();
  const check = (id: string): boolean => {
    if (hasActiveAncestor.has(id)) return hasActiveAncestor.get(id)!;
    if (visiting.has(id)) return false;
    visiting.add(id);
    const n = byId.get(id);
    let bad = false;
    if (n) {
      for (const pid of n.parentIds) {
        if (!byId.has(pid)) continue;
        if (!settledIds.has(pid) || check(pid)) {
          bad = true;
          break;
        }
      }
    }
    visiting.delete(id);
    hasActiveAncestor.set(id, bad);
    return bad;
  };

  const eligible = new Set<string>();
  for (const id of settledIds) {
    if (!check(id)) eligible.add(id);
  }
  if (eligible.size < 2) return [];

  // Connected components among eligible settled nodes
  const adj = new Map<string, Set<string>>();
  for (const id of eligible) adj.set(id, new Set());
  for (const id of eligible) {
    const n = byId.get(id)!;
    for (const pid of n.parentIds) {
      if (eligible.has(pid)) {
        adj.get(id)!.add(pid);
        adj.get(pid)!.add(id);
      }
    }
  }

  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const id of eligible) {
    if (seen.has(id)) continue;
    const comp: string[] = [];
    const stack = [id];
    while (stack.length > 0) {
      const curr = stack.pop()!;
      if (seen.has(curr)) continue;
      seen.add(curr);
      comp.push(curr);
      for (const nxt of adj.get(curr) ?? []) {
        if (!seen.has(nxt)) stack.push(nxt);
      }
    }
    if (comp.length >= 2) groups.push(comp);
  }
  return groups;
}

export function applyCollapsedGroups(
  nodes: readonly WorkNode[],
  collapsedGroups: readonly string[][]
): NodeCollapseResult {
  if (!collapsedGroups.length) {
    return { nodes: [...nodes], stackToMembers: {} };
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const memberToStack = new Map<string, string>();
  const stackNodes: WorkNode[] = [];
  const stackToMembers: Record<string, string[]> = {};

  collapsedGroups.forEach((rawIds, idx) => {
    const validIds = rawIds.filter((id) => byId.has(id));
    if (validIds.length < 2) return;
    const memberSet = new Set(validIds);
    const stackId = `stack-${idx}-${validIds.slice().sort().join('_').slice(0, 24)}`;
    stackToMembers[stackId] = validIds;
    for (const id of validIds) memberToStack.set(id, stackId);

    const members = validIds.map((id) => byId.get(id)!);
    const fileMap = new Map<string, TouchedFileStat>();
    const extParents = new Set<string>();
    let totalAdded = 0;
    let totalRemoved = 0;

    for (const m of members) {
      for (const pid of m.parentIds) {
        if (!memberSet.has(pid) && byId.has(pid)) extParents.add(pid);
      }
      for (const f of m.files) {
        if (!fileMap.has(f.path)) fileMap.set(f.path, f);
        totalAdded += f.added ?? 0;
        totalRemoved += f.removed ?? 0;
      }
    }

    const allProven = members.every((m) => m.status === 'proven');
    const summaryBits = members.map((m) => m.title).slice(0, 4).join(' · ');
    const diffText =
      totalAdded > 0 || totalRemoved > 0 ? ` · +${totalAdded} −${totalRemoved}` : '';

    stackNodes.push({
      id: stackId,
      repoId: members[0].repoId,
      parentIds: Array.from(extParents),
      title: `${members.length} settled steps ▸`,
      summary: `${summaryBits}. Click to expand on canvas.${fileMap.size ? ` (${fileMap.size} files${diffText})` : ''}`,
      status: allProven ? 'proven' : 'done',
      step: 'you',
      agent: members[0].agent,
      files: Array.from(fileMap.values()),
      isCollapsedStack: true,
      stackedNodeIds: validIds,
      updatedMinutesAgo: Math.max(...members.map((m) => m.updatedMinutesAgo)),
      createdOrder: Math.min(...members.map((m) => m.createdOrder)),
    });
  });

  if (stackNodes.length === 0) {
    return { nodes: [...nodes], stackToMembers: {} };
  }

  const visibleNodes: WorkNode[] = [
    ...stackNodes,
    ...nodes
      .filter((n) => !memberToStack.has(n.id))
      .map((n) => {
        const remapped = Array.from(
          new Set(n.parentIds.map((pid) => memberToStack.get(pid) ?? pid))
        );
        return { ...n, parentIds: remapped };
      }),
  ];

  return { nodes: visibleNodes, stackToMembers };
}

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

function buildSharedFileArcPath(
  a: PositionedNode,
  b: PositionedNode
): { path: string; x1: number; y1: number; x2: number; y2: number; midX: number; midY: number } {
  const sameCol = Math.abs(a.x - b.x) < NODE_WIDTH * 0.5;
  if (sameCol) {
    const upper = a.y <= b.y ? a : b;
    const lower = a.y <= b.y ? b : a;
    const x1 = upper.x + Math.round(upper.width / 2);
    const y1 = upper.y + upper.height;
    const x2 = lower.x + Math.round(lower.width / 2);
    const y2 = lower.y;
    const curveOffset = Math.max(26, Math.round(Math.abs(y2 - y1) * 0.35));
    const cx = Math.max(x1, x2) + curveOffset;
    return {
      path: `M ${x1},${y1} Q ${cx},${Math.round((y1 + y2) / 2)} ${x2},${y2}`,
      x1,
      y1,
      x2,
      y2,
      midX: Math.round((x1 + x2 + 2 * cx) / 4),
      midY: Math.round((y1 + y2) / 2),
    };
  }
  const left = a.x <= b.x ? a : b;
  const right = a.x <= b.x ? b : a;
  const x1 = left.x + Math.round(left.width / 2);
  const y1 = left.y;
  const x2 = right.x + Math.round(right.width / 2);
  const y2 = right.y;
  const arcY = Math.min(y1, y2) - 34;
  return {
    path: `M ${x1},${y1} Q ${Math.round((x1 + x2) / 2)},${arcY} ${x2},${y2}`,
    x1,
    y1,
    x2,
    y2,
    midX: Math.round((x1 + x2) / 2),
    midY: Math.round((y1 + y2 + 2 * arcY) / 4),
  };
}

export function computeDagLayout(
  nodes: readonly WorkNode[],
  customPositions: Readonly<Record<string, NodePosition>> = {},
  userEdgeKeys: ReadonlySet<string> = new Set(),
  explicitCouplings: readonly BoardCouplingRecord[] = []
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

  const hasAnyEdges = nodes.some((n) =>
    n.parentIds.some((pid) => pid !== n.id && byId.has(pid))
  );
  const useRootGrid = !hasAnyEdges && nodes.length >= 4;
  const gridCols = nodes.length >= 7 ? 3 : 2;

  const positioned: PositionedNode[] = nodes.map((n, idx) => {
    const d = depthMemo.get(n.id) ?? 0;
    const custom = customPositions[n.id];
    const gridX = (idx % gridCols) * (NODE_WIDTH + 34) + 56;
    const gridY = Math.floor(idx / gridCols) * (NODE_HEIGHT + 30) + 72;
    return {
      node: n,
      depth: useRootGrid ? idx % gridCols : d,
      x: custom ? custom.x : useRootGrid ? gridX : d * RANK_STEP_X + 64,
      y: custom ? custom.y : useRootGrid ? gridY : (autoY.get(n.id) ?? 0) + shiftY,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      hasIncoming: incomingSet.has(n.id),
      hasOutgoing: outgoingSet.has(n.id),
    };
  });

  const posById = new Map<string, PositionedNode>(positioned.map((p) => [p.node.id, p]));

  // Directed parent -> child cubic Bezier edges (flow vs queued)
  const edges: LayoutEdge[] = [];
  for (const child of positioned) {
    for (const pid of child.node.parentIds) {
      const parent = posById.get(pid);
      if (!parent || pid === child.node.id) continue;
      const x1 = parent.x + parent.width;
      const y1 = parent.y + Math.round(parent.height / 2);
      const x2 = child.x;
      const y2 = child.y + Math.round(child.height / 2);
      const isQueuedEdge =
        child.node.status === 'queued' &&
        Boolean(
          child.node.waitsFor &&
            parent.node.title.toLowerCase().includes(child.node.waitsFor.toLowerCase().slice(0, 12))
        );
      const edgeKey = `${parent.node.id}->${child.node.id}`;
      edges.push({
        id: `edge:${edgeKey}`,
        fromId: parent.node.id,
        toId: child.node.id,
        kind: isQueuedEdge ? 'queued' : 'flow',
        label: isQueuedEdge ? 'waits' : undefined,
        x1,
        y1,
        x2,
        y2,
        path: buildBezierPath(x1, y1, x2, y2),
        midX: Math.round((x1 + x2) / 2),
        midY: Math.round((y1 + y2) / 2),
        userAdded: userEdgeKeys.has(edgeKey),
      });
    }
  }

  // Cross-branch shared_file collision arcs between concurrent active nodes (capped at 4 to stay crisp)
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
    const arc = buildSharedFileArcPath(a, b);
    const baseName = filePath.split('/').pop() || filePath;
    edges.push({
      id: `shared:${key}`,
      fromId: idA,
      toId: idB,
      kind: 'shared_file',
      label: baseName,
      ...arc,
    });
  };

  for (const c of explicitCouplings) {
    if (c.sharedFiles.length > 0) {
      addSharedArc(c.fromId, c.toId, c.sharedFiles[0]);
    }
  }

  const fileOwners = new Map<string, string[]>();
  for (const p of positioned) {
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

/** The last line of a card. Its status stands at the top already. */
export function formatNodeEvidence(node: WorkNode): string {
  if (node.isCollapsedStack) {
    return `${node.files.length} ${node.files.length === 1 ? 'file' : 'files'} · click to expand`;
  }
  if (node.status === 'pinned') {
    return node.files.length > 0
      ? `Context pinned · ${node.files.length} ${node.files.length === 1 ? 'file' : 'files'}`
      : `Context pinned · ${formatShortAge(node.updatedMinutesAgo)}`;
  }
  if (node.status === 'needs_you') {
    return node.sharedFile ? `shared ${node.sharedFile}` : 'Waiting for your answer';
  }
  if (node.waitsFor) {
    return `waits for ${node.waitsFor}`;
  }
  if (node.status === 'queued' && node.queueNote) {
    return node.queueNote;
  }
  if (node.status === 'running' && node.logIsCopy) {
    const doing = node.rawLog?.at(-1)?.content.trim().split('\n')[0];
    if (doing) return doing;
  }
  if (node.sharedFile) {
    return `shared ${node.sharedFile}`;
  }
  const totalAdded = node.files.reduce((s, f) => s + (f.added ?? 0), 0);
  const totalRemoved = node.files.reduce((s, f) => s + (f.removed ?? 0), 0);
  if (node.files.length > 0) {
    const fileLabel = `${node.files.length} ${node.files.length === 1 ? 'file' : 'files'}`;
    if (totalAdded > 0 || totalRemoved > 0) {
      return `${fileLabel} +${totalAdded} −${totalRemoved}`;
    }
    return node.files[0].path;
  }
  return formatShortAge(node.updatedMinutesAgo);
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

/** The step's real chat has the outcome now: drop what was only assumed while the turn ran. */
export function settleStepInOverlay(before: WorkGraphOverlay, nodeId: string): WorkGraphOverlay {
  // A step made here is not at work any more either; until RAT's list has its chat this is all there is to show
  const made = before.addedNodes.some((n) => n.id === nodeId && n.status === 'running');
  const overlay = made
    ? { ...before, addedNodes: before.addedNodes.map((n) => (n.id === nodeId ? { ...n, status: 'done' as const } : n)) }
    : before;
  const patch = overlay.nodePatches[nodeId];
  if (!patch) return overlay;
  const {
    status: _status,
    step: _step,
    summary: _summary,
    needsYouQuestion: _question,
    conversationId: _conversation,
    updatedMinutesAgo: _age,
    ...kept
  } = patch;
  const { [nodeId]: _gone, ...others } = overlay.nodePatches;
  return { ...overlay, nodePatches: Object.keys(kept).length > 0 ? { ...others, [nodeId]: kept } : others };
}

/** A step made here whose first message has not come through yet; after that it is a chat like any other. */
function neverAnswered(overlay: WorkGraphOverlay | undefined, nodeId: string): boolean {
  return Boolean(overlay?.addedNodes.some((n) => n.id === nodeId && n.status === 'running'));
}

/** The turn never started: an existing step goes back to what RAT knows, a new one says why it is not running. */
export function unsentStepInOverlay(overlay: WorkGraphOverlay, nodeId: string, error: string): WorkGraphOverlay {
  return neverAnswered(overlay, nodeId)
    ? patchWorkNodeInOverlay(overlay, nodeId, { status: 'red', summary: error })
    : settleStepInOverlay(overlay, nodeId);
}

/**
 * The desk's own copy of a turn that was not sent. An existing step has its real chat, so the copy would stand beside it
 * as a second step: it goes, or into the archive when the agent already said something.
 */
export function putAwayUnsentCopy(
  conversations: WorkspaceConversation[],
  overlay: WorkGraphOverlay | undefined,
  convId: string,
  nodeId: string,
  heard: string
): WorkspaceConversation[] {
  const copy = conversations.find((c) => c.id === convId);
  const isTheStep = nodeId === `conv-node-${convId}` || neverAnswered(overlay, nodeId);
  if (!copy || isTheStep || copy.messages.some((m) => m.streaming)) return conversations;
  if (!heard.trim() && copy.messages.length <= 2) return conversations.filter((c) => c !== copy);
  return conversations.map((c) => (c === copy ? { ...c, archived: true } : c));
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

export function unlinkNodesInOverlay(
  overlay: WorkGraphOverlay,
  fromId: string,
  toId: string
): WorkGraphOverlay {
  const nextAdded = overlay.addedEdges.filter(
    (e) => !(e.fromId === fromId && e.toId === toId)
  );
  const prevRemoved = overlay.removedEdges ?? [];
  const alreadyRemoved = prevRemoved.some(
    (e) => e.fromId === fromId && e.toId === toId
  );
  const nextRemoved = alreadyRemoved
    ? prevRemoved
    : [...prevRemoved, { fromId, toId }];
  return {
    ...overlay,
    addedEdges: nextAdded,
    removedEdges: nextRemoved,
  };
}

export function removeNodeInOverlay(
  overlay: WorkGraphOverlay,
  nodeId: string
): WorkGraphOverlay {
  const isAdded = overlay.addedNodes.some((n) => n.id === nodeId);
  const nextAddedNodes = isAdded
    ? overlay.addedNodes.filter((n) => n.id !== nodeId)
    : overlay.addedNodes;
  const prevRemoved = overlay.removedNodeIds ?? [];
  const nextRemovedNodes = isAdded || prevRemoved.includes(nodeId)
    ? prevRemoved
    : [...prevRemoved, nodeId];
  const nextAddedEdges = overlay.addedEdges.filter(
    (e) => e.fromId !== nodeId && e.toId !== nodeId
  );
  const nextPositions = { ...overlay.positions };
  delete nextPositions[nodeId];
  return {
    ...overlay,
    addedNodes: nextAddedNodes,
    removedNodeIds: nextRemovedNodes,
    addedEdges: nextAddedEdges,
    positions: nextPositions,
  };
}

export function collapseGroupsInOverlay(
  overlay: WorkGraphOverlay,
  newGroups: readonly string[][]
): WorkGraphOverlay {
  const existing = overlay.collapsedGroups ?? [];
  const usedIds = new Set(existing.flat());
  const toAdd = newGroups.filter(
    (g) => g.length >= 2 && g.every((id) => !usedIds.has(id))
  );
  if (toAdd.length === 0) return overlay;
  return {
    ...overlay,
    collapsedGroups: [...existing, ...toAdd],
  };
}

export function expandStackInOverlay(
  overlay: WorkGraphOverlay,
  memberIds: readonly string[]
): WorkGraphOverlay {
  const targetSet = new Set(memberIds);
  const nextGroups = (overlay.collapsedGroups ?? []).filter(
    (g) => !g.every((id) => targetSet.has(id))
  );
  return {
    ...overlay,
    collapsedGroups: nextGroups,
  };
}

// ---------------------------------------------------------------------------
// Live Data Ingestion + Overlay Application
// ---------------------------------------------------------------------------

/** Shown as "Stopped", not "Failed" (`formatNodeStatusLabel`). */
const CUT_OFF = { status: 'red', summary: 'Stopped. It reached its token limit before it was done. Send "continue" to go on.' } as const;

function extractSharedFileFromRelation(relation?: string): string | undefined {
  if (!relation) return undefined;
  const touched = /(?:also touched|imports|touches|edits|shared)\s+([\w./-]+\.[a-z0-9]+)/i.exec(
    relation
  );
  return touched?.[1];
}

export function mapLineJobToWorkNode(
  job: LineJob,
  index: number,
  boardFiles?: readonly string[],
  conversation?: WorkspaceConversation
): WorkNode {
  const isFinished = job.state === 'finished';
  const noteLower = (job.note || '').toLowerCase();
  const isProven = isFinished && noteLower.includes('proven');
  // The server writes exactly "failed" on a finished job; without board data this is the only sign of it
  const isFailed = isFinished && noteLower.trim() === 'failed';
  const isRed = isFailed || (!isFinished && (noteLower.includes('red') || noteLower.includes('fix 1')));
  const status: WorkNodeStatus =
    job.state === 'needs_you'
      ? 'needs_you'
      : job.state === 'queued'
        ? 'queued'
        : isProven
          ? 'proven'
          : isRed
            ? 'red'
            : isFinished
              ? 'done'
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
    parentIds: job.openedBy ? [job.openedBy] : [],
    ...(job.openedBy ? { openedBy: job.openedBy } : {}),
    ...(job.agentId ? { agentId: job.agentId } : {}),
    ...(job.agentName ? { agentName: job.agentName } : {}),
    ...(job.agentRole ? { agentRole: job.agentRole } : {}),
    ...(job.agentActivity ? { agentActivity: job.agentActivity } : {}),
    ...(job.state === 'queued' && job.note ? { queueNote: job.note } : {}),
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
        ? [{ key: '0', label: 'Go on until proven', prompt: '0' }] // its own answers are added from the board
        : undefined,
    conversationId: conversation?.id,
    rawLog: conversation?.messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      agent: m.execution?.agent,
    })),
    ...(job.archived ? { archived: true } : {}),
    ...(job.source ? { source: job.source } : {}),
    ...(job.transcriptKey ? { transcriptKey: job.transcriptKey } : {}),
    ...(job.transcriptAlsoKeys?.length ? { transcriptAlsoKeys: job.transcriptAlsoKeys } : {}),
    updatedMinutesAgo: job.minutes,
    createdOrder: index,
  };
}

function detectIntraRepoSharedFiles(nodes: WorkNode[]): WorkNode[] {
  const active = nodes.filter(
    (n) => n.status !== 'proven' && n.status !== 'done'
  );
  if (active.length < 2) return nodes;

  const activeById = new Map(active.map((n) => [n.id, n]));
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
      const peers = owners.get(f.path) ?? [];
      const hasConcurrentPeer = peers.some((peerId) => {
        if (peerId === n.id) return false;
        const peer = activeById.get(peerId);
        if (!peer) return false;
        return !n.parentIds.includes(peerId) && !peer.parentIds.includes(n.id);
      });
      if (hasConcurrentPeer) {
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
  // No project yet, or none with a chat, is real too: the sample is only for a desk that has no RAT behind it
  const useLive = liveAvailable;

  let baseRepos: RepoWorkGraph[];
  if (useLive) {
    const boardByProject = new Map<string, BoardProjectPayload>();
    for (const bp of boardPayloads) {
      if (bp.project) boardByProject.set(bp.project, bp);
    }
    const projectNameById = new Map<string, string>(projects.map((p) => [p.id, p.name]));

    baseRepos = lineData.projects.map((lp) => {
      const board = boardByProject.get(lp.project);
      const boardSessions = board?.sessions ?? [];
      const boardCouplings = board?.couplings ?? [];
      const sessionById = new Map(boardSessions.map((s) => [s.id, s]));
      const sessionByTitle = new Map(
        boardSessions.map((s) => [s.title.trim().toLowerCase(), s])
      );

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

      // The home chat last, so that the others keep their order. It is called like the project, so it is only found by its id
      const nodes: WorkNode[] = [...lp.jobs, ...(lp.home ? [lp.home] : [])].map((job, idx) => {
        const isHome = job === lp.home;
        const sMatch =
          sessionById.get(job.id) ??
          (job.source || isHome ? undefined : sessionByTitle.get(job.title.trim().toLowerCase()));
        const boardMatch = boardByTitle.get(job.title.trim().toLowerCase());
        const convMatch = conversations.find(
          (c) =>
            !c.archived &&
            (c.id === job.id ||
              (!isHome && job.title.trim() !== '' && c.title.toLowerCase().includes(job.title.toLowerCase())))
        );
        const mapped = mapLineJobToWorkNode(
          job,
          idx,
          sMatch?.touchedFiles ?? job.files ?? boardMatch?.files,
          convMatch
        );
        if (sMatch) {
          if (isHome) {
            // keeps the project's name
          } else if (sMatch.title && !sMatch.title.toLowerCase().startsWith('[pasted')) {
            mapped.title = shownChatName(sMatch.title, mapped.title);
          } else if (mapped.title.toLowerCase().startsWith('[pasted')) {
            mapped.title = deriveCleanNodeTitle(
              sMatch.needsYouQuestion || job.question || sMatch.settled || job.summary || mapped.title
            );
          }
          if (sMatch.loopPath?.length) mapped.loopPath = sMatch.loopPath;
          if (mapped.status !== 'running' && mapped.status !== 'queued') {
            if (sMatch.status === 'failed') mapped.status = 'red';
            else if (sMatch.status === 'stopped') Object.assign(mapped, CUT_OFF);
            else if (sMatch.status === 'proven') mapped.status = 'proven';
          }
          if (sMatch.needsYouQuestion && !mapped.needsYouQuestion) {
            mapped.needsYouQuestion = sMatch.needsYouQuestion;
          }
          if (Array.isArray(sMatch.needsYouOptions) && sMatch.needsYouOptions.length > 0) {
            const realOpts: QuickActionOption[] = sMatch.needsYouOptions
              .slice(0, 9)
              .map((label, i) => ({
                key: String(i + 1),
                label,
                prompt: String(i + 1),
                ...(sMatch.needsYouRecommended === i ? { recommended: true } : {}),
              }));
            if (sMatch.offersGoOnOrder !== false) {
              realOpts.push({ key: '0', label: 'Go on until proven', prompt: '0' });
            }
            mapped.quickActions = realOpts;
          }
          if (typeof sMatch.offersGoOnOrder === 'boolean') {
            mapped.offersGoOnOrder = sMatch.offersGoOnOrder;
            if (!sMatch.offersGoOnOrder && mapped.quickActions) {
              mapped.quickActions = mapped.quickActions.filter((a) => a.key !== '0');
            }
          }
          if (sMatch.queuedBehindId && !mapped.parentIds.includes(sMatch.queuedBehindId)) {
            mapped.parentIds.push(sMatch.queuedBehindId);
          }
          if (sMatch.settled && (!mapped.summary || mapped.summary === 'Working in repository.')) {
            mapped.summary = sMatch.settled;
          }
          if (sMatch.archived) {
            mapped.archived = true;
          }
        } else if (mapped.title.toLowerCase().startsWith('[pasted')) {
          mapped.title = deriveCleanNodeTitle(job.question || job.summary || mapped.title);
        }
        if (isHome && lp.home?.empty) mapped.untouched = true;
        return mapped;
      });

      // Add any live board sessions not already present in lineData.jobs
      const existingNodeIds = new Set(nodes.map((n) => n.id));
      for (const s of boardSessions) {
        if (existingNodeIds.has(s.id)) continue;
        const st: WorkNodeStatus =
          s.status === 'failed' || s.status === 'stopped'
            ? 'red'
            : s.status === 'needs_you'
              ? 'needs_you'
              : s.status === 'queued'
                ? 'queued'
                : s.status === 'proven'
                  ? 'proven'
                  : s.status === 'done'
                    ? 'done'
                    : 'running';
        const lastStep = (s.activeNode || s.loopPath?.[s.loopPath.length - 1] || 'do') as Step;
        nodes.push({
          id: s.id,
          repoId: lp.project,
          parentIds: s.queuedBehindId ? [s.queuedBehindId] : [],
          title: shownChatName(s.title),
          summary: s.status === 'stopped' ? CUT_OFF.summary : s.settled || s.needsYouQuestion || 'Active session.',
          status: st,
          step: WORK_STEPS.includes(lastStep) ? lastStep : 'do',
          agent: s.agent || 'claude',
          files: (s.touchedFiles ?? []).map((p) => ({ path: p })),
          needsYouQuestion: s.needsYouQuestion,
          offersGoOnOrder: s.offersGoOnOrder,
          quickActions:
            st === 'needs_you'
              ? s.offersGoOnOrder === false
                ? []
                : [{ key: '0', label: 'Go on until proven', prompt: '0' }]
              : undefined,
          ...(s.archived ? { archived: true } : {}),
          updatedMinutesAgo: s.updatedAtMinutesAgo ?? 0,
          createdOrder: nodes.length,
        });
      }

      // Apply explicit board couplings as sharedFile hints
      for (const c of boardCouplings) {
        const shared = c.sharedFiles[0];
        if (!shared) continue;
        const fromNode = nodes.find((n) => n.id === c.fromId);
        const toNode = nodes.find((n) => n.id === c.toId);
        if (fromNode && !fromNode.sharedFile) fromNode.sharedFile = shared;
        if (toNode && !toNode.sharedFile) toNode.sharedFile = shared;
      }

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
        [
          ...nodes.map((n) => n.conversationId),
          // already on the canvas as the step they belong to
          ...activeOverlay.addedNodes.map((n) => n.conversationId),
          ...Object.values(activeOverlay.nodePatches).map((p) => p.conversationId),
        ].filter((id): id is string => Boolean(id))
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
        ...(lp.home ? { home: nodes.find((n) => n.id === lp.home!.id) } : {}),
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
    // Its turn is over (the desk's copy is gone) and RAT has no such chat: it was moved away, and nobody works on it
    const underWay = conversations.some((c) => c.id === added.conversationId);
    if (useLive && added.status === 'running' && !underWay && !repoMap.get(added.repoId)?.nodes.some((n) => n.id === added.id)) continue;
    let repo = repoMap.get(added.repoId);
    if (!repo) {
      repo = { repoId: added.repoId, counts: emptyCounts(), nodes: [] };
      repoMap.set(added.repoId, repo);
      baseRepos.push(repo);
    }
    const real = repo.nodes.find((n) => n.id === added.id);
    if (real) {
      // RAT has the chat: its state counts, the place the user gave it on the canvas stays
      real.parentIds = Array.from(new Set([...real.parentIds, ...added.parentIds]));
      real.conversationId ??= added.conversationId;
      real.rawInput ??= added.rawInput;
    } else {
      repo.nodes.push({
        ...added,
        parentIds: [...added.parentIds],
        files: added.files.map((f) => ({ ...f })),
      });
    }
  }

  const removedNodeSet = new Set(activeOverlay.removedNodeIds ?? []);
  const removedEdgeKeys = new Set(
    (activeOverlay.removedEdges ?? []).map((e) => `${e.fromId}->${e.toId}`)
  );
  const convById = new Map(conversations.map((c) => [c.id, c]));

  const finalRepos = baseRepos.map((repo) => {
    const visibleNodes = repo.nodes.filter((n) => !removedNodeSet.has(n.id));
    const patchedNodes: WorkNode[] = visibleNodes.map((node) => {
      const patch = activeOverlay.nodePatches[node.id];
      const base: WorkNode = patch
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
        : { ...node };

      // Live conversation sync for ALL nodes (including spawned addedNodes)
      if (base.conversationId && base.status !== 'pinned') {
        const conv = convById.get(base.conversationId);
        if (conv && conv.messages.length > 0) {
          base.rawLog = conv.messages.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.role === 'assistant' ? withoutNameLine(m.content) : m.content,
            agent: m.execution?.agent,
          }));
          base.logIsCopy = base.id !== `conv-node-${conv.id}`;
          const isStreaming = conv.messages.some((m) => m.streaming);
          const lastAssistant = [...conv.messages]
            .reverse()
            .find((m) => m.role === 'assistant');
          if (isStreaming) {
            base.status = 'running';
          } else if (lastAssistant?.error) {
            base.status = 'red';
            base.summary = deriveDistilledSummary(
              lastAssistant.error || lastAssistant.content || base.summary
            );
          } else if (lastAssistant && base.status === 'running') {
            const text = lastAssistant.content || '';
            const askMatch = /<ask>([\s\S]*?)<\/ask>/i.exec(text);
            if (askMatch) {
              base.status = 'needs_you';
              base.step = 'you';
              base.needsYouQuestion = askMatch[1].trim().slice(0, 220);
            } else {
              base.status =
                lastAssistant.execution?.verification?.status === 'verified' ? 'proven' : 'done';
              base.step = 'you';
              const distilled = deriveDistilledSummary(text);
              if (distilled) base.summary = distilled;
            }
          }
        }
      }

      // Apply user-wired port-to-port edges & filter removed edges
      const extraParents = activeOverlay.addedEdges
        .filter((e) => e.toId === base.id)
        .map((e) => e.fromId);
      const mergedParents = Array.from(new Set([...base.parentIds, ...extraParents])).filter(
        (pid) => !removedNodeSet.has(pid) && !removedEdgeKeys.has(`${pid}->${base.id}`)
      );
      return {
        ...base,
        parentIds: mergedParents,
      };
    });

    const homeId = repo.home?.id;
    return {
      ...repo,
      ...(homeId ? { home: patchedNodes.find((n) => n.id === homeId) ?? repo.home } : {}),
      nodes: detectIntraRepoSharedFiles(patchedNodes.filter((n) => n.id !== homeId)),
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
  workspace: WorkGraphWorkspaceData,
  archiveState?: ArchiveStateData | null,
  overlay?: WorkGraphOverlay | null
): WaitingNodeItem[] {
  const merged = mergeArchiveStates(archiveState, overlay);
  const items: WaitingNodeItem[] = [];
  for (const repo of workspace.repos) {
    if (repo.home?.status === 'needs_you') items.push({ repoId: repo.repoId, node: repo.home });
    for (const node of repo.nodes) {
      if (node.status !== 'needs_you') continue;
      const key = workNodeArchiveKey(repo.repoId, node.id);
      if (merged.binnedIds.has(key)) continue;
      const rec = merged.items[key];
      const vis: ItemVisibility = rec?.visibility ?? defaultVisibilityForNode(node);
      if (vis !== 'active' || isUntangleChat(node)) continue;
      items.push({ repoId: repo.repoId, node });
    }
  }
  return items.sort((a, b) => b.node.updatedMinutesAgo - a.node.updatedMinutesAgo);
}

// ---------------------------------------------------------------------------
// Slice 3: Orthogonal Visibility ("Shelved vs Binned") & 3-Tier Anti-Clutter
// ---------------------------------------------------------------------------

export function workNodeArchiveKey(repoId: string, nodeId: string): string {
  return `worknode:${repoId}:${nodeId}`;
}

/** An earlier chat that lies in the background. One of another app is filed with them too, but may be at work right now. */
export function liesBack(pastKey: string | undefined, status: WorkNode['status'] | undefined): boolean {
  return Boolean(pastKey) && status !== 'running';
}

export function defaultVisibilityForNode(node: WorkNode): ItemVisibility {
  return node.archived ? 'shelved' : 'active';
}

export function defaultWorkStatusForNode(node: WorkNode): ItemWorkStatus {
  if (node.status === 'proven' || node.status === 'done') return 'done';
  if (node.status === 'queued') return 'paused';
  return 'open';
}

export function createEmptyArchiveState(): ArchiveStateData {
  return {
    available: false,
    items: {},
    binnedIds: [],
  };
}

export function mergeArchiveStates(
  serverState?: ArchiveStateData | null,
  overlay?: WorkGraphOverlay | null
): { items: Record<string, ArchiveItemRecord>; binnedIds: Set<string> } {
  if (serverState?.available) {
    return {
      items: { ...(serverState.items ?? {}) },
      binnedIds: new Set(serverState.binnedIds ?? []),
    };
  }
  const items: Record<string, ArchiveItemRecord> = {
    ...(serverState?.items ?? {}),
    ...(overlay?.archiveItems ?? {}),
  };
  const binnedIds = new Set<string>([
    ...(serverState?.binnedIds ?? []),
    ...(overlay?.binnedKeys ?? []),
  ]);
  return { items, binnedIds };
}

export function applyArchiveMutationToState(
  state: ArchiveStateData,
  mutation: ArchiveStateMutation
): ArchiveStateData {
  const key = mutation.key.trim();
  if (!key) return state;

  const nextItems: Record<string, ArchiveItemRecord> = { ...(state.items ?? {}) };
  const binnedSet = new Set<string>(state.binnedIds ?? []);

  if (mutation.action === 'bin') {
    binnedSet.add(key);
  } else if (mutation.action === 'unbin') {
    binnedSet.delete(key);
  }

  const prev = nextItems[key];
  const hasFieldUpdate =
    mutation.visibility !== undefined ||
    mutation.workStatus !== undefined ||
    mutation.relatedNodeId !== undefined ||
    mutation.repo !== undefined ||
    mutation.title !== undefined;

  if (hasFieldUpdate) {
    const nextVis = mutation.visibility ?? prev?.visibility;
    const nextWs = mutation.workStatus ?? prev?.work_status;
    nextItems[key] = {
      ...(nextVis ? { visibility: nextVis } : {}),
      ...(nextWs ? { work_status: nextWs } : {}),
      related_node_id:
        mutation.relatedNodeId !== undefined
          ? mutation.relatedNodeId
          : (prev?.related_node_id ?? null),
      repo: mutation.repo !== undefined ? mutation.repo : (prev?.repo ?? null),
      title: mutation.title !== undefined ? mutation.title : (prev?.title ?? null),
      updated_at: new Date().toISOString(),
    };
  }

  return {
    ...state,
    items: nextItems,
    binnedIds: Array.from(binnedSet).sort(),
  };
}

export function applyArchiveMutationToOverlay(
  overlay: WorkGraphOverlay,
  mutation: ArchiveStateMutation
): WorkGraphOverlay {
  const key = mutation.key.trim();
  if (!key) return overlay;

  const nextItems: Record<string, ArchiveItemRecord> = { ...(overlay.archiveItems ?? {}) };
  const binnedSet = new Set<string>(overlay.binnedKeys ?? []);

  if (mutation.action === 'bin') {
    binnedSet.add(key);
  } else if (mutation.action === 'unbin') {
    binnedSet.delete(key);
  }

  const prev = nextItems[key];
  const hasFieldUpdate =
    mutation.visibility !== undefined ||
    mutation.workStatus !== undefined ||
    mutation.relatedNodeId !== undefined ||
    mutation.repo !== undefined ||
    mutation.title !== undefined;

  if (hasFieldUpdate) {
    const nextVis = mutation.visibility ?? prev?.visibility;
    const nextWs = mutation.workStatus ?? prev?.work_status;
    nextItems[key] = {
      ...(nextVis ? { visibility: nextVis } : {}),
      ...(nextWs ? { work_status: nextWs } : {}),
      related_node_id:
        mutation.relatedNodeId !== undefined
          ? mutation.relatedNodeId
          : (prev?.related_node_id ?? null),
      repo: mutation.repo !== undefined ? mutation.repo : (prev?.repo ?? null),
      title: mutation.title !== undefined ? mutation.title : (prev?.title ?? null),
      updated_at: new Date().toISOString(),
    };
  }

  const nextBinned = Array.from(binnedSet).sort();
  return {
    ...overlay,
    ...(Object.keys(nextItems).length > 0 ? { archiveItems: nextItems } : {}),
    ...(nextBinned.length > 0 ? { binnedKeys: nextBinned } : { binnedKeys: undefined }),
  };
}

const MATCH_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'when', 'only',
  'then', 'than', 'were', 'been', 'have', 'will', 'your', 'about', 'after',
  'before', 'under', 'over', 'step', 'node', 'work', 'task', 'chat', 'session',
]);

function tokenizeForMatch(text: string): Set<string> {
  const tokens = new Set<string>();
  const matches = text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
  for (const tok of matches) {
    if (tok.length < 3 || MATCH_STOPWORDS.has(tok)) continue;
    tokens.add(tok);
  }
  return tokens;
}

function fileBasename(filePath: string): string {
  const parts = filePath.split('/');
  return (parts[parts.length - 1] || filePath).toLowerCase();
}

function parseMinutesAgoFromIso(iso?: string | null, fallback = 60): number {
  if (!iso) return fallback;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return fallback;
  const diff = Math.round((Date.now() - ts) / 60000);
  return Math.max(0, diff);
}

/** The chat an archive entry is the transcript of, as the graph names it; '' for a log or a document. */
function appChatId(entry: ArchiveEntryRecord): string {
  if (entry.source === 'claude') return `claude:${(entry.id.split('/').pop() ?? '').replace(/\.jsonl$/, '')}`;
  if (entry.source === 'antigravity') return `antigravity:${entry.id.split('/')[0]}`;
  return '';
}

/**
 * Classifies a repository's WorkNodes and external archive entries into the 3 visual tiers:
 * 1. Foreground (`visibility === 'active'`, not binned)
 * 2. Ghost badge (`visibility === 'shelved'`, unfinished `open` | `paused`, attached to best
 *    foreground node via relatedNodeId / shared file / token overlap, or repo-level pill)
 * 3. Deep background (`done` | `abandoned` shelved items, or old unrelated shelved items)
 * Binned items are excluded completely from all 3 tiers and returned in `binnedItems`.
 */
export function classifyRepoAntiClutter(params: {
  repo: RepoWorkGraph;
  archiveEntries?: readonly ArchiveEntryRecord[];
  archiveState?: ArchiveStateData | null;
  overlay?: WorkGraphOverlay | null;
  /** Shelved unattached items older than this threshold drop to Deep background (default 14 days). */
  maxGhostAgeMinutes?: number;
}): RepoAntiClutterResult {
  const {
    repo,
    archiveEntries = [],
    archiveState,
    overlay,
    maxGhostAgeMinutes = 14 * 24 * 60,
  } = params;

  const { items: stateItems, binnedIds } = mergeArchiveStates(archiveState, overlay);

  const foregroundNodes: WorkNode[] = [];
  const shelvedWorkNodes: Array<{
    key: string;
    node: WorkNode;
    workStatus: ItemWorkStatus;
    relatedNodeId: string | null;
  }> = [];
  const binnedItems: BinnedDisplayItem[] = [];
  const seenKeys = new Set<string>();

  for (const node of repo.nodes) {
    const key = node.archiveKey ?? workNodeArchiveKey(repo.repoId, node.id);
    seenKeys.add(key);
    if (binnedIds.has(key)) {
      binnedItems.push({
        key,
        kind: 'worknode',
        repoId: repo.repoId,
        title: node.title,
        source: node.agent || 'worknode',
      });
      continue;
    }
    const rec = stateItems[key];
    const visibility: ItemVisibility = node.status === 'running' && !node.source ? 'active' : rec?.visibility ?? defaultVisibilityForNode(node);
    const workStatus: ItemWorkStatus = rec?.work_status ?? defaultWorkStatusForNode(node);

    if (visibility === 'active') {
      const effectiveNode: WorkNode =
        workStatus === 'done' && node.status !== 'running' && node.status !== 'queued' && !isSettledStatus(node.status)
          ? { ...node, status: 'done', step: 'you', needsYouQuestion: undefined }
          : node;
      foregroundNodes.push(effectiveNode);
    } else {
      shelvedWorkNodes.push({
        key,
        node,
        workStatus,
        relatedNodeId: rec?.related_node_id ?? null,
      });
    }
  }

  // External archive entries matching this repository (excluding worknode duplicates & binned)
  const repoLower = repo.repoId.toLowerCase();
  const repoArchiveEntries: ArchiveEntryRecord[] = [];
  const appChatIds = new Set(repo.nodes.filter((n) => n.source).map((n) => n.id));
  for (const entry of archiveEntries) {
    if (seenKeys.has(entry.key) || appChatIds.has(appChatId(entry))) continue;
    const entryRepo = (stateItems[entry.key]?.repo ?? entry.repo ?? '').toLowerCase();
    if (entryRepo && entryRepo !== repoLower) continue;
    if (!entryRepo) continue;
    seenKeys.add(entry.key);

    if (binnedIds.has(entry.key)) {
      binnedItems.push({
        key: entry.key,
        kind: 'archive',
        repoId: repo.repoId,
        title: stateItems[entry.key]?.title || entry.title || entry.id,
        source: entry.source,
      });
      continue;
    }

    const rec = stateItems[entry.key];
    const visibility: ItemVisibility = rec?.visibility ?? entry.visibility ?? 'shelved';
    const workStatus: ItemWorkStatus = rec?.work_status ?? entry.work_status ?? 'open';

    if (visibility === 'active') {
      // Restored external archive entry materializes cleanly as a foreground chip
      const relatedParent = rec?.related_node_id ?? entry.related_node_id ?? null;
      const parentIds =
        relatedParent && foregroundNodes.some((n) => n.id === relatedParent)
          ? [relatedParent]
          : [];
      foregroundNodes.push({
        id: entry.key,
        archiveKey: entry.key,
        repoId: repo.repoId,
        parentIds,
        title: shownChatName(rec?.title || entry.title || entry.id),
        summary: entry.summary || `Restored from ${entry.source} archive.`,
        status: workStatus === 'done' ? 'done' : 'pinned',
        step: 'you',
        agent: entry.source,
        files: (entry.files ?? []).map((p) => ({ path: p })),
        rawInput: entry.content,
        updatedMinutesAgo:
          entry.updatedMinutesAgo ?? parseMinutesAgoFromIso(rec?.updated_at ?? entry.updated_at, 15),
        createdOrder: foregroundNodes.length + 100,
      });
    } else {
      repoArchiveEntries.push({
        ...entry,
        visibility,
        work_status: workStatus,
        related_node_id: rec?.related_node_id ?? entry.related_node_id ?? null,
      });
    }
  }

  // Pre-index foreground nodes for zero-token attachment matching
  const fgById = new Map<string, WorkNode>(foregroundNodes.map((n) => [n.id, n]));
  const fgIndex = foregroundNodes.map((n) => {
    const filePaths = new Set<string>(n.files.map((f) => f.path.toLowerCase()));
    if (n.sharedFile) filePaths.add(n.sharedFile.toLowerCase());
    const fileBases = new Set<string>(Array.from(filePaths).map(fileBasename));
    const tokens = tokenizeForMatch(`${n.title} ${n.summary} ${Array.from(filePaths).join(' ')}`);
    return { node: n, filePaths, fileBases, tokens };
  });

  const findBestForegroundAttachment = (candidate: {
    relatedNodeId: string | null;
    parentIds?: readonly string[];
    files: readonly string[];
    title: string;
    summary: string;
  }): { nodeId: string | null; score: number } => {
    // 1. Explicit relatedNodeId wins
    if (candidate.relatedNodeId && fgById.has(candidate.relatedNodeId)) {
      return { nodeId: candidate.relatedNodeId, score: 100 };
    }
    // 2. Direct parent/child edge to a foreground node
    if (candidate.parentIds) {
      for (const pid of candidate.parentIds) {
        if (fgById.has(pid)) {
          return { nodeId: pid, score: 60 };
        }
      }
    }

    const candPaths = new Set(candidate.files.map((f) => f.toLowerCase()));
    const candBases = new Set(Array.from(candPaths).map(fileBasename));
    const candTokens = tokenizeForMatch(`${candidate.title} ${candidate.summary}`);

    let bestId: string | null = null;
    let bestScore = 0;

    for (const fg of fgIndex) {
      let score = 0;
      for (const fp of candPaths) {
        if (fg.filePaths.has(fp)) score += 16;
      }
      if (score === 0) {
        for (const base of candBases) {
          if (fg.fileBases.has(base)) score += 10;
        }
      }
      let tokenOverlap = 0;
      for (const tok of candTokens) {
        if (fg.tokens.has(tok)) tokenOverlap += 1;
      }
      if (tokenOverlap >= 2) {
        score += tokenOverlap * 3;
      }
      if (score > bestScore) {
        bestScore = score;
        bestId = fg.node.id;
      }
    }

    return bestScore >= 6 ? { nodeId: bestId, score: bestScore } : { nodeId: null, score: 0 };
  };

  const ghostByNodeId: Record<string, ShelvedDisplayItem[]> = {};
  const repoGhostItems: ShelvedDisplayItem[] = [];
  const deepBackgroundItems: ShelvedDisplayItem[] = [];
  const allShelvedItems: ShelvedDisplayItem[] = [];

  const placeShelvedItem = (item: ShelvedDisplayItem, explicitBackendTier?: ArchiveTier) => {
    const isFinished = item.workStatus === 'done' || item.workStatus === 'abandoned';
    if (isFinished) {
      const deepItem: ShelvedDisplayItem = { ...item, tier: 'deep_background' };
      deepBackgroundItems.push(deepItem);
      allShelvedItems.push(deepItem);
      return;
    }

    const match = findBestForegroundAttachment({
      relatedNodeId: item.relatedNodeId,
      parentIds: item.node?.parentIds,
      files: item.files,
      title: item.title,
      summary: item.summary,
    });

    if (match.nodeId) {
      const ghostItem: ShelvedDisplayItem = {
        ...item,
        relatedNodeId: match.nodeId,
        tier: 'ghost',
        score: Math.max(item.score, match.score),
      };
      const list = ghostByNodeId[match.nodeId] ?? [];
      list.push(ghostItem);
      ghostByNodeId[match.nodeId] = list;
      allShelvedItems.push(ghostItem);
      return;
    }

    const isOldUnrelated =
      item.updatedMinutesAgo > maxGhostAgeMinutes ||
      (explicitBackendTier === 'deep_background' && item.score <= 0);

    if (isOldUnrelated) {
      const deepItem: ShelvedDisplayItem = { ...item, tier: 'deep_background' };
      deepBackgroundItems.push(deepItem);
      allShelvedItems.push(deepItem);
    } else {
      const repoGhost: ShelvedDisplayItem = { ...item, tier: 'ghost', relatedNodeId: null };
      repoGhostItems.push(repoGhost);
      allShelvedItems.push(repoGhost);
    }
  };

  for (const sw of shelvedWorkNodes) {
    const files = sw.node.files.map((f) => f.path);
    if (sw.node.sharedFile && !files.includes(sw.node.sharedFile)) {
      files.push(sw.node.sharedFile);
    }
    placeShelvedItem({
      key: sw.key,
      kind: 'worknode',
      repoId: repo.repoId,
      title: sw.node.title,
      summary: sw.node.summary,
      visibility: 'shelved',
      workStatus: sw.workStatus,
      tier: 'ghost',
      relatedNodeId: sw.relatedNodeId,
      files,
      source: sw.node.agent || 'rat',
      entryId: sw.node.id,
      node: sw.node,
      content: sw.node.rawInput,
      updatedMinutesAgo: sw.node.updatedMinutesAgo,
      score: 0,
    });
  }

  const nodeIds = new Set(repo.nodes.map((n) => n.id));
  for (const entry of repoArchiveEntries) {
    // RAT's session folder also holds its own files (flows.log, _chats.json, ledgers), and the chats already on the map
    const inSession = entry.source === 'rat_state' ? /^sessions\/[^/]+\/(.+)$/.exec(entry.id) : null;
    if (inSession) {
      const chat = /^([^_./][^./]*)\.jsonl$/.exec(inSession[1]);
      if (!chat || nodeIds.has(chat[1])) continue;
    }
    const rec = stateItems[entry.key];
    const age =
      entry.updatedMinutesAgo ?? parseMinutesAgoFromIso(rec?.updated_at ?? entry.updated_at, 120);
    placeShelvedItem(
      {
        key: entry.key,
        kind: 'archive',
        repoId: repo.repoId,
        title: rec?.title || entry.title || entry.id,
        summary: entry.summary || `Shelved ${entry.source} session (${entry.work_status}).`,
        visibility: 'shelved',
        workStatus: entry.work_status,
        tier: entry.tier ?? 'ghost',
        relatedNodeId: entry.related_node_id ?? null,
        files: entry.files ?? [],
        source: entry.source,
        entryId: entry.id,
        content: entry.content,
        updatedMinutesAgo: age,
        score: entry.score ?? 0,
      },
      entry.tier
    );
  }

  // Sort ghost lists by relevance score desc, then recency asc
  for (const list of Object.values(ghostByNodeId)) {
    list.sort((a, b) => b.score - a.score || a.updatedMinutesAgo - b.updatedMinutesAgo);
  }
  repoGhostItems.sort((a, b) => b.score - a.score || a.updatedMinutesAgo - b.updatedMinutesAgo);
  deepBackgroundItems.sort((a, b) => a.updatedMinutesAgo - b.updatedMinutesAgo);

  return {
    foregroundNodes,
    ghostByNodeId,
    repoGhostItems,
    deepBackgroundItems,
    binnedItems,
    allShelvedItems,
  };
}

export function collectBinnedItemsAcrossRepos(params: {
  workspace: WorkGraphWorkspaceData;
  archiveEntries?: readonly ArchiveEntryRecord[];
  archiveState?: ArchiveStateData | null;
  overlay?: WorkGraphOverlay | null;
}): BinnedDisplayItem[] {
  const { workspace, archiveEntries = [], archiveState, overlay } = params;
  const { items: stateItems, binnedIds } = mergeArchiveStates(archiveState, overlay);
  if (binnedIds.size === 0) return [];

  const found = new Map<string, BinnedDisplayItem>();
  for (const repo of workspace.repos) {
    for (const node of repo.nodes) {
      const key = node.archiveKey ?? workNodeArchiveKey(repo.repoId, node.id);
      if (binnedIds.has(key)) {
        found.set(key, {
          key,
          kind: 'worknode',
          repoId: repo.repoId,
          title: stateItems[key]?.title || node.title,
          source: node.agent || 'worknode',
        });
      }
    }
  }
  for (const entry of archiveEntries) {
    if (binnedIds.has(entry.key) && !found.has(entry.key)) {
      found.set(entry.key, {
        key: entry.key,
        kind: 'archive',
        repoId: stateItems[entry.key]?.repo || entry.repo || 'archive',
        title: stateItems[entry.key]?.title || entry.title || entry.id,
        source: entry.source,
      });
    }
  }
  for (const key of binnedIds) {
    if (!found.has(key)) {
      const rec = stateItems[key];
      const parts = key.split(':');
      const kind: 'worknode' | 'archive' = parts[0] === 'worknode' ? 'worknode' : 'archive';
      found.set(key, {
        key,
        kind,
        repoId: rec?.repo || (kind === 'worknode' ? parts[1] || 'repo' : 'archive'),
        title: rec?.title || parts[parts.length - 1] || key,
        source: parts[0] || 'item',
      });
    }
  }
  return Array.from(found.values());
}

/**
 * Searches across active foreground nodes AND shelved/deep-archive items,
 * strictly excluding all binned items.
 */
export function searchWorkspaceWithDeepArchive(params: {
  workspace: WorkGraphWorkspaceData;
  archiveEntries?: readonly ArchiveEntryRecord[];
  archiveState?: ArchiveStateData | null;
  overlay?: WorkGraphOverlay | null;
  query: string;
}): WorkspaceSearchResult {
  const { workspace, archiveEntries = [], archiveState, overlay, query } = params;
  const q = query.trim().toLowerCase();
  if (!q) return { activeHits: [], deepArchiveHits: [] };

  const activeHits: WaitingNodeItem[] = [];
  const deepArchiveHits: ShelvedDisplayItem[] = [];
  const seenArchiveKeys = new Set<string>();

  for (const repo of workspace.repos) {
    const classified = classifyRepoAntiClutter({
      repo,
      archiveEntries,
      archiveState,
      overlay,
    });
    for (const node of classified.foregroundNodes) {
      const hay = `${node.title} ${node.summary} ${repo.repoId} ${node.files.map((f) => f.path).join(' ')}`.toLowerCase();
      if (hay.includes(q)) {
        activeHits.push({ repoId: repo.repoId, node });
      }
    }
    for (const item of classified.allShelvedItems) {
      seenArchiveKeys.add(item.key);
      const hay = `${item.title} ${item.summary} ${item.repoId} ${item.source} ${item.files.join(' ')}`.toLowerCase();
      if (hay.includes(q)) {
        deepArchiveHits.push(item);
      }
    }
  }

  // Also search any external archive entries whose repo isn't currently in workspace.repos
  const { items: stateItems, binnedIds } = mergeArchiveStates(archiveState, overlay);
  for (const entry of archiveEntries) {
    if (seenArchiveKeys.has(entry.key) || binnedIds.has(entry.key)) continue;
    const rec = stateItems[entry.key];
    const visibility = rec?.visibility ?? entry.visibility ?? 'shelved';
    if (visibility === 'active') continue;
    const title = rec?.title || entry.title || entry.id;
    const repoId = rec?.repo || entry.repo || 'archive';
    const summary = entry.summary || `Archived ${entry.source} session.`;
    const hay = `${title} ${summary} ${repoId} ${entry.source} ${(entry.files ?? []).join(' ')}`.toLowerCase();
    if (hay.includes(q)) {
      deepArchiveHits.push({
        key: entry.key,
        kind: 'archive',
        repoId,
        title,
        summary,
        visibility: 'shelved',
        workStatus: rec?.work_status ?? entry.work_status ?? 'done',
        tier: 'deep_background',
        relatedNodeId: rec?.related_node_id ?? entry.related_node_id ?? null,
        files: entry.files ?? [],
        source: entry.source,
        entryId: entry.id,
        content: entry.content,
        updatedMinutesAgo: entry.updatedMinutesAgo ?? parseMinutesAgoFromIso(entry.updated_at, 1440),
        score: entry.score ?? 0,
      });
    }
  }

  return {
    activeHits: activeHits.slice(0, 8),
    deepArchiveHits: deepArchiveHits.slice(0, 10),
  };
}
