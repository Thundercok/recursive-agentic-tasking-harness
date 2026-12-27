import type { GraphBounds } from './graphLayout';
import type { LineData, LineJob, Step } from './line';
import { computeDiffStats } from './ratCoreBridge';
import type { WorkspaceConversation, WorkspaceProject } from './workspaceStore';

export type ChatLensMode =
  | 'gravity_map'
  | 'drift_lineage'
  | 'repo_swimlanes'
  | 'focus_board';

export type ChatRole =
  | 'anchor'
  | 'helper'
  | 'continuation'
  | 'retry'
  | 'competitor'
  | 'spinoff'
  | 'tangent'
  | 'dead_end';

export type ChatEdgeKind =
  | 'serves'
  | 'returns_to'
  | 'continues'
  | 'supersedes'
  | 'competes_with'
  | 'spun_off_from'
  | 'file_handoff_24h';

export type ChatStatus =
  | 'needs_you'
  | 'running'
  | 'queued'
  | 'failed'
  | 'done'
  | 'paused';

export type ChatDriftBand = 'core' | 'supporting' | 'spinoff_zone' | 'margin';

export type CheckVerdict = 'proven' | 'passed' | 'rejected' | 'running' | 'none';

export interface BoardJobItem {
  id: string;
  title?: string;
  agent?: string;
  status?: string;
  step?: string;
  repo?: string;
  worktree?: string;
  queuedBehindId?: string;
  files?: string[];
  question?: string;
  summary?: string;
  minutes?: number;
}

export interface BoardProjectPayload {
  available?: boolean;
  project: string;
  jobs?: BoardJobItem[];
}

export interface ChatDriftBreakdown {
  score: number;
  band: ChatDriftBand;
  signals: string[];
}

export interface FoldBackRecord {
  id: string;
  fromChatId: string;
  toChatId: string;
  note: string;
  createdAt: string;
}

export interface ChatNode {
  id: string;
  conversationId?: string;
  title: string;
  repoId: string;
  worktree?: string;
  agent: string;
  role: ChatRole;
  /** Root Chat 0 ID that this chat orbits or originated from. For an anchor, anchorId === id. */
  anchorId: string;
  /** Immediate parent chat this chat branched/spawned from, or null for root Chat 0. */
  parentChatId: string | null;
  /** Original anchor ID if this chat graduated into its own independent project/anchor. */
  originAnchorId?: string | null;
  status: ChatStatus;
  stage: Step;
  checkVerdict: CheckVerdict;
  driftScore: number;
  driftBand: ChatDriftBand;
  driftSignals: string[];
  yakShaveDepth: number;
  quarantined: boolean;
  touchedFiles: string[];
  startedMinutesAgo: number;
  lastActiveMinutesAgo: number;
  durationMinutes: number;
  messageCount: number;
  tokenEstimate?: number;
  hitTokenCap?: boolean;
  summary: string;
  needsYouQuestion?: string;
  quickReplies?: string[];
  diffPreview?: string;
  liveSyncState?: 'streaming' | 'synced' | 'error';
  liveDiffStats?: { added: number; removed: number; files: number };
  manual?: boolean;
}

export interface ChatRelationEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: ChatEdgeKind;
  confirmed: boolean;
  confidence?: number;
  label?: string;
  reason?: string;
  sharedFiles?: string[];
  handoffNote?: string;
  hoursApart?: number;
  manual?: boolean;
}

export type SoftSuggestionKind =
  | 'link'
  | 'promote_spinoff'
  | 'quarantine_tangent'
  | 'inject_handoff';

export interface SoftSuggestion {
  id: string;
  kind: SoftSuggestionKind;
  sourceChatId: string;
  targetChatId?: string;
  proposedEdgeKind?: ChatEdgeKind;
  reason: string;
  confidence: number;
  handoffNote?: string;
  sharedFiles?: string[];
}

export interface ChatCluster {
  anchorId: string;
  title: string;
  repoId: string;
  memberCount: number;
  helperCount: number;
  driftingCount: number;
  marginCount: number;
  isSpinoffProject: boolean;
}

export interface ChatRelationGraph {
  clusters: ChatCluster[];
  nodes: ChatNode[];
  edges: ChatRelationEdge[];
  suggestions: SoftSuggestion[];
  foldBacks: FoldBackRecord[];
  source: 'live' | 'sample';
}

export type ChatEdgeVisibility = Record<ChatEdgeKind, boolean>;

export const DEFAULT_CHAT_EDGE_VISIBILITY: ChatEdgeVisibility = {
  serves: true,
  returns_to: true,
  continues: true,
  supersedes: true,
  competes_with: true,
  spun_off_from: true,
  file_handoff_24h: true,
};

export interface ChatScopeFilter {
  anchorId: string | null;
  repoId: string | null;
  roleFilter: ChatRole | 'all';
  needsYouOnly: boolean;
  hideMargin: boolean;
  showSoftWires: boolean;
  query: string;
}

export const DEFAULT_CHAT_SCOPE_FILTER: ChatScopeFilter = {
  anchorId: null,
  repoId: null,
  roleFilter: 'all',
  needsYouOnly: false,
  hideMargin: false,
  showSoftWires: true,
  query: '',
};

export interface SpawnChatSpec {
  title: string;
  repoId: string;
  role: 'helper' | 'continuation' | 'retry' | 'competitor';
  agent?: string;
  summary?: string;
  conversationId?: string;
}

export interface ChatNodePatch {
  title?: string;
  role?: ChatRole;
  anchorId?: string;
  parentChatId?: string | null;
  originAnchorId?: string | null;
  quarantined?: boolean;
  status?: ChatStatus;
  repoId?: string;
  summary?: string;
  conversationId?: string;
  needsYouQuestion?: string;
  driftOverride?: number;
}

export interface ChatRelationOverlay {
  version: 2;
  addedChats: ChatNode[];
  confirmedEdges: ChatRelationEdge[];
  removedEdgeIds: string[];
  dismissedSuggestionIds: string[];
  acknowledgedHandoffIds: string[];
  nodePatches: Record<string, ChatNodePatch>;
  foldBacks: FoldBackRecord[];
  nodeOffsets: Record<string, { dx: number; dy: number }>;
  collapsedAnchorIds: string[];
}

export interface ChatOverlayHistory {
  past: ChatRelationOverlay[];
  present: ChatRelationOverlay;
  future: ChatRelationOverlay[];
}

export interface PositionedChatNode {
  node: ChatNode;
  x: number;
  y: number;
  width: number;
  height: number;
  clusterAnchorId: string;
}

export interface DriftZoneBand {
  id: ChatDriftBand;
  label: string;
  hint: string;
  x: number;
  width: number;
}

export interface RepoLaneHeader {
  repoId: string;
  y: number;
  height: number;
  count: number;
}

export interface ClusterRowBand {
  anchorId: string;
  title: string;
  repoId: string;
  y: number;
  height: number;
  isSpinoffProject: boolean;
}

export interface ChatLayoutResult {
  nodes: PositionedChatNode[];
  bounds: GraphBounds;
  driftBands?: DriftZoneBand[];
  repoLanes?: RepoLaneHeader[];
  clusterBands?: ClusterRowBand[];
}

export interface DriftLineagePoint {
  node: ChatNode;
  x: number;
  endX: number;
  y: number;
  tier: 'anchor' | 'serving' | 'diverged' | 'margin';
  anchorRowIndex: number;
  startedMinutesAgo: number;
}

export interface DriftLineageResult {
  points: DriftLineagePoint[];
  maxMinutesAgo: number;
  trackLeft: number;
  trackRight: number;
  clusters: Array<{
    anchorId: string;
    title: string;
    repoId: string;
    topY: number;
    height: number;
    spinoffDividerY: number | null;
    marginDividerY: number | null;
  }>;
  width: number;
  height: number;
}

export interface FocusBoardColumns {
  anchors: ChatNode[];
  serving: ChatNode[];
  spinoffs: ChatNode[];
  margin: ChatNode[];
}

// ---------------------------------------------------------------------------
// Labels, Visual Metadata & Palette Helpers (editorial, zero-pill)
// ---------------------------------------------------------------------------

export const CHAT_ROLE_LABELS: Record<ChatRole, string> = {
  anchor: 'Chat 0 · Anchor',
  helper: 'Serving Chat 0',
  continuation: 'Context handoff',
  retry: 'Fresh retry',
  competitor: 'A/B compare',
  spinoff: 'Spin-off project',
  tangent: 'Tangent · Yak-shave',
  dead_end: 'Dead end',
};

export const CHAT_EDGE_LABELS: Record<ChatEdgeKind, string> = {
  serves: 'Serves Chat 0',
  returns_to: 'Folds back',
  continues: 'Handoff',
  supersedes: 'Supersedes',
  competes_with: 'A/B race',
  spun_off_from: 'Spun off',
  file_handoff_24h: '24h file contact',
};

export const DRIFT_BAND_META: Record<
  ChatDriftBand,
  { label: string; range: string; hint: string }
> = {
  core: {
    label: 'Core orbit',
    range: '0–30%',
    hint: 'Directly advancing or answering Chat 0',
  },
  supporting: {
    label: 'Supporting & parallel',
    range: '31–64%',
    hint: 'Cross-repo helpers, handoffs, or A/B explorations',
  },
  spinoff_zone: {
    label: 'Diverged & detours',
    range: '65%+',
    hint: 'Outgrowing Chat 0 — graduate into own project or park to quiet margin',
  },
  margin: {
    label: 'Quiet margin',
    range: 'Parked',
    hint: 'Parked tangents, deep yak-shaves, or superseded dead ends',
  },
};

const REPO_TONES = [
  { border: '#C96442', tint: 'rgba(201, 100, 66, 0.12)', ink: '#C96442' },
  { border: '#5A84B8', tint: 'rgba(90, 132, 184, 0.12)', ink: '#5A84B8' },
  { border: '#548A64', tint: 'rgba(84, 138, 100, 0.12)', ink: '#548A64' },
  { border: '#C27D2E', tint: 'rgba(194, 125, 46, 0.12)', ink: '#C27D2E' },
  { border: '#9370A8', tint: 'rgba(147, 112, 168, 0.12)', ink: '#9370A8' },
] as const;

export function getRepoTone(repoId: string): (typeof REPO_TONES)[number] {
  let hash = 0;
  for (let i = 0; i < repoId.length; i += 1) {
    hash = (hash * 31 + repoId.charCodeAt(i)) >>> 0;
  }
  return REPO_TONES[hash % REPO_TONES.length];
}

// ---------------------------------------------------------------------------
// Overlay & Undo/Redo History
// ---------------------------------------------------------------------------

export function createEmptyChatRelationOverlay(): ChatRelationOverlay {
  return {
    version: 2,
    addedChats: [],
    confirmedEdges: [],
    removedEdgeIds: [],
    dismissedSuggestionIds: [],
    acknowledgedHandoffIds: [],
    nodePatches: {},
    foldBacks: [],
    nodeOffsets: {},
    collapsedAnchorIds: [],
  };
}

export function hasChatRelationOverlayChanges(
  overlay: ChatRelationOverlay | undefined
): boolean {
  if (!overlay) return false;
  return (
    overlay.addedChats.length > 0 ||
    overlay.confirmedEdges.length > 0 ||
    overlay.removedEdgeIds.length > 0 ||
    overlay.dismissedSuggestionIds.length > 0 ||
    overlay.acknowledgedHandoffIds.length > 0 ||
    Object.keys(overlay.nodePatches).length > 0 ||
    overlay.foldBacks.length > 0 ||
    Object.keys(overlay.nodeOffsets).length > 0 ||
    overlay.collapsedAnchorIds.length > 0
  );
}

const VALID_ROLES = new Set<ChatRole>([
  'anchor',
  'helper',
  'continuation',
  'retry',
  'competitor',
  'spinoff',
  'tangent',
  'dead_end',
]);

const VALID_EDGES = new Set<ChatEdgeKind>([
  'serves',
  'returns_to',
  'continues',
  'supersedes',
  'competes_with',
  'spun_off_from',
  'file_handoff_24h',
]);

export function normalizeChatRelationOverlay(
  raw: unknown
): ChatRelationOverlay | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  // Gracefully ignore legacy v1 task-PM overlays
  if (obj.version !== 2) return null;

  const addedChats = Array.isArray(obj.addedChats)
    ? obj.addedChats.filter(
        (n): n is ChatNode =>
          Boolean(
            n &&
              typeof n === 'object' &&
              typeof (n as ChatNode).id === 'string' &&
              typeof (n as ChatNode).title === 'string' &&
              VALID_ROLES.has((n as ChatNode).role)
          )
      )
    : [];

  const confirmedEdges = Array.isArray(obj.confirmedEdges)
    ? obj.confirmedEdges.filter(
        (e): e is ChatRelationEdge =>
          Boolean(
            e &&
              typeof e === 'object' &&
              typeof (e as ChatRelationEdge).id === 'string' &&
              typeof (e as ChatRelationEdge).fromId === 'string' &&
              typeof (e as ChatRelationEdge).toId === 'string' &&
              VALID_EDGES.has((e as ChatRelationEdge).kind)
          )
      )
    : [];

  const stringArray = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

  const nodePatches: Record<string, ChatNodePatch> = {};
  if (obj.nodePatches && typeof obj.nodePatches === 'object') {
    for (const [key, val] of Object.entries(obj.nodePatches as Record<string, unknown>)) {
      if (val && typeof val === 'object') {
        nodePatches[key] = val as ChatNodePatch;
      }
    }
  }

  const nodeOffsets: Record<string, { dx: number; dy: number }> = {};
  if (obj.nodeOffsets && typeof obj.nodeOffsets === 'object') {
    for (const [key, val] of Object.entries(obj.nodeOffsets as Record<string, unknown>)) {
      if (
        val &&
        typeof val === 'object' &&
        typeof (val as { dx?: unknown }).dx === 'number' &&
        typeof (val as { dy?: unknown }).dy === 'number' &&
        Number.isFinite((val as { dx: number }).dx) &&
        Number.isFinite((val as { dy: number }).dy)
      ) {
        nodeOffsets[key] = {
          dx: (val as { dx: number }).dx,
          dy: (val as { dy: number }).dy,
        };
      }
    }
  }

  const foldBacks = Array.isArray(obj.foldBacks)
    ? obj.foldBacks.filter(
        (f): f is FoldBackRecord =>
          Boolean(
            f &&
              typeof f === 'object' &&
              typeof (f as FoldBackRecord).id === 'string' &&
              typeof (f as FoldBackRecord).fromChatId === 'string' &&
              typeof (f as FoldBackRecord).toChatId === 'string'
          )
      )
    : [];

  return {
    version: 2,
    addedChats,
    confirmedEdges,
    removedEdgeIds: stringArray(obj.removedEdgeIds),
    dismissedSuggestionIds: stringArray(obj.dismissedSuggestionIds),
    acknowledgedHandoffIds: stringArray(obj.acknowledgedHandoffIds),
    nodePatches,
    foldBacks,
    nodeOffsets,
    collapsedAnchorIds: stringArray(obj.collapsedAnchorIds),
  };
}

const MAX_HISTORY_DEPTH = 40;

export function createChatOverlayHistory(
  initial: ChatRelationOverlay = createEmptyChatRelationOverlay()
): ChatOverlayHistory {
  return { past: [], present: initial, future: [] };
}

export function pushChatOverlayHistory(
  history: ChatOverlayHistory,
  next: ChatRelationOverlay
): ChatOverlayHistory {
  if (next === history.present) return history;
  const past = [...history.past, history.present].slice(-MAX_HISTORY_DEPTH);
  return { past, present: next, future: [] };
}

export function undoChatOverlayHistory(
  history: ChatOverlayHistory
): ChatOverlayHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future].slice(0, MAX_HISTORY_DEPTH),
  };
}

export function redoChatOverlayHistory(
  history: ChatOverlayHistory
): ChatOverlayHistory {
  if (history.future.length === 0) return history;
  const [next, ...rest] = history.future;
  return {
    past: [...history.past, history.present].slice(-MAX_HISTORY_DEPTH),
    present: next,
    future: rest,
  };
}

// ---------------------------------------------------------------------------
// Text, File & Drift Intelligence (Deterministic, Zero LLM Cost)
// ---------------------------------------------------------------------------

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'when',
  'then',
  'than',
  'have',
  'has',
  'was',
  'were',
  'are',
  'not',
  'but',
  'can',
  'will',
  'just',
  'also',
  'fix',
  'add',
  'update',
  'check',
  'make',
  'need',
  'want',
  'chat',
  'task',
  'cua',
  'cho',
  'voi',
  'nay',
  'nhung',
  'khi',
  'thi',
  'lam',
  'mot',
  'hai',
  'cac',
]);

export function extractTopicTokens(text: string): Set<string> {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, ' ')
    .trim();
  const tokens = new Set<string>();
  for (const part of normalized.split(/\s+/)) {
    if (part.length < 3 || STOP_WORDS.has(part)) continue;
    // Split slash paths into meaningful stems too
    if (part.includes('/')) {
      for (const seg of part.split('/')) {
        const clean = seg.replace(/\.[a-z0-9]+$/, '');
        if (clean.length >= 3 && !STOP_WORDS.has(clean)) tokens.add(clean);
      }
    } else {
      const clean = part.replace(/\.[a-z0-9]+$/, '');
      if (clean.length >= 3 && !STOP_WORDS.has(clean)) tokens.add(clean);
    }
  }
  return tokens;
}

export function extractFilesFromDiffAndText(
  diffText: string | undefined,
  prose: string
): string[] {
  const files = new Set<string>();
  if (diffText) {
    const diffRe = /^\+\+\+\s+b\/(.+)$/gm;
    let m: RegExpExecArray | null;
    while ((m = diffRe.exec(diffText)) !== null) {
      if (m[1] && m[1] !== '/dev/null') files.add(m[1].trim());
    }
  }
  const pathRe =
    /\b([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+\.(?:ts|tsx|js|jsx|py|go|rs|sql|json|css|md|yml|yaml|toml))\b/g;
  let pm: RegExpExecArray | null;
  while ((pm = pathRe.exec(prose)) !== null) {
    if (pm[1]) files.add(pm[1]);
  }
  return Array.from(files).slice(0, 12);
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

export function classifyDriftBand(
  score: number,
  role: ChatRole,
  quarantined: boolean
): ChatDriftBand {
  if (quarantined) return 'margin';
  if (role === 'anchor') return 'core';
  if (role === 'spinoff' || role === 'tangent' || score >= 65) return 'spinoff_zone';
  if (score >= 31) return 'supporting';
  return 'core';
}

export function computeYakShaveBreadcrumb(
  chatId: string,
  nodeById: Map<string, ChatNode>
): ChatNode[] {
  const chain: ChatNode[] = [];
  const visited = new Set<string>();
  let curr = nodeById.get(chatId);
  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    chain.push(curr);
    if (!curr.parentChatId || curr.role === 'anchor') break;
    curr = nodeById.get(curr.parentChatId);
  }
  return chain.reverse();
}

export function computeChatDrift(
  chat: ChatNode,
  anchor: ChatNode | undefined,
  yakShaveDepth: number,
  overrideScore?: number
): ChatDriftBreakdown {
  if (chat.role === 'anchor' || !anchor || anchor.id === chat.id) {
    return {
      score: 0,
      band: 'core',
      signals: ['Root Chat 0 anchor'],
    };
  }

  if (typeof overrideScore === 'number' && Number.isFinite(overrideScore)) {
    const clamped = Math.max(0, Math.min(100, Math.round(overrideScore)));
    return {
      score: clamped,
      band: classifyDriftBand(clamped, chat.role, chat.quarantined),
      signals: ['Manual drift calibration'],
    };
  }

  const anchorTokens = extractTopicTokens(`${anchor.title} ${anchor.summary}`);
  const chatTokens = extractTopicTokens(`${chat.title} ${chat.summary}`);
  const lexicalSim = jaccardSimilarity(anchorTokens, chatTokens);

  const anchorFiles = new Set(anchor.touchedFiles);
  const chatFiles = new Set(chat.touchedFiles);
  const fileSim = jaccardSimilarity(anchorFiles, chatFiles);

  const signals: string[] = [];
  // Base semantic divergence (0..58)
  let raw = Math.round((1 - lexicalSim) * 52);
  if (lexicalSim >= 0.35) {
    signals.push(`High topic alignment (${Math.round(lexicalSim * 100)}% shared terms)`);
  } else if (lexicalSim <= 0.12) {
    signals.push('Low lexical overlap with Chat 0');
  } else {
    signals.push(`Partial topic overlap (${Math.round(lexicalSim * 100)}%)`);
  }

  // File overlap pulls drift down; completely disjoint edited files push it up
  if (anchorFiles.size > 0 && chatFiles.size > 0) {
    if (fileSim > 0) {
      raw -= Math.round(fileSim * 28);
      signals.push('Touches overlapping files with Chat 0');
    } else {
      raw += 14;
      signals.push('Edits disjoint file set');
    }
  }

  // Repo shift
  if (chat.repoId !== anchor.repoId) {
    raw += 14;
    signals.push(`Shifted repo (${anchor.repoId} -> ${chat.repoId})`);
  }

  // Yak-shave depth penalty
  if (yakShaveDepth >= 2) {
    raw += Math.min(26, (yakShaveDepth - 1) * 14);
    signals.push(`Yak-shave depth ${yakShaveDepth} from Chat 0`);
  }

  // Sustained independent momentum on divergent topic signals spin-off potential
  if (chat.messageCount >= 6 && lexicalSim < 0.18 && fileSim === 0) {
    raw += 10;
    signals.push(`Sustained independent thread (${chat.messageCount} msgs)`);
  }

  // Role anchors for continuations/retries/competitors
  if (chat.role === 'continuation') {
    raw = Math.min(raw, 28);
    signals.push('Context-cap continuation of Chat 0');
  } else if (chat.role === 'retry') {
    raw = Math.min(raw, 34);
    signals.push('Fresh retry targeting same goal');
  } else if (chat.role === 'dead_end') {
    signals.push('Superseded dead end');
  } else if (chat.role === 'tangent') {
    raw = Math.max(raw, 72);
    signals.push('Marked as off-topic tangent');
  }

  const score = Math.max(4, Math.min(98, Math.round(raw)));
  const band = classifyDriftBand(score, chat.role, chat.quarantined);
  return { score, band, signals };
}

// ---------------------------------------------------------------------------
// 24-Hour File Handoff Contact Engine (RAT Research: 2026-12-26)
// ---------------------------------------------------------------------------

export function formatMinutesAgoShort(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 2) return 'just now';
  if (m < 60) return `${m}m ago`;
  const hrs = Math.round(m / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export function buildFileHandoffLine(
  priorChat: ChatNode,
  sharedFiles: readonly string[]
): string {
  const filesPart =
    sharedFiles.length <= 2
      ? sharedFiles.join(', ')
      : `${sharedFiles.slice(0, 2).join(', ')} (+${sharedFiles.length - 2} more)`;
  const when = formatMinutesAgoShort(priorChat.lastActiveMinutesAgo);
  const verdict =
    priorChat.checkVerdict === 'proven'
      ? 'check proven'
      : priorChat.checkVerdict === 'passed'
        ? 'check passed (no new test)'
        : priorChat.checkVerdict === 'rejected'
          ? 'check rejected'
          : priorChat.checkVerdict === 'running'
            ? 'still running'
            : 'unchecked';
  const what = (priorChat.summary || priorChat.title).slice(0, 96);
  return `Context from recent chat "${priorChat.title}" (${when}): edited ${filesPart} for "${what}" — ${verdict}.`;
}

export function detectFileHandoffs24h(
  nodes: readonly ChatNode[]
): ChatRelationEdge[] {
  const edges: ChatRelationEdge[] = [];
  const seenPairs = new Set<string>();
  const WINDOW_MIN = 24 * 60;

  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i];
      const b = nodes[j];
      if (a.touchedFiles.length === 0 || b.touchedFiles.length === 0) continue;
      const diffMinutes = Math.abs(a.lastActiveMinutesAgo - b.lastActiveMinutesAgo);
      if (diffMinutes > WINDOW_MIN) continue;

      const bSet = new Set(b.touchedFiles);
      const shared = a.touchedFiles.filter((f) => bSet.has(f));
      if (shared.length === 0) continue;

      // Older chat hands off context to the more recently active chat
      const [prior, later] =
        a.lastActiveMinutesAgo >= b.lastActiveMinutesAgo ? [a, b] : [b, a];
      const pairKey = `${prior.id}->${later.id}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const hoursApart = Math.max(0.1, Math.round((diffMinutes / 60) * 10) / 10);
      const handoffNote = buildFileHandoffLine(prior, shared);

      edges.push({
        id: `auto-handoff-${prior.id}-${later.id}`,
        fromId: prior.id,
        toId: later.id,
        kind: 'file_handoff_24h',
        confirmed: true,
        confidence: 1,
        label: `24h · ${shared.length} file${shared.length === 1 ? '' : 's'}`,
        reason: `${prior.title} edited ${shared[0]} ${formatMinutesAgoShort(prior.lastActiveMinutesAgo)} (${prior.checkVerdict})`,
        sharedFiles: shared,
        handoffNote,
        hoursApart,
      });
    }
  }
  return edges;
}

// ---------------------------------------------------------------------------
// Soft ("Ghost") Wire & Behavioral Suggestion Inference
// ---------------------------------------------------------------------------

export function inferSoftSuggestions(
  nodes: readonly ChatNode[],
  existingEdges: readonly ChatRelationEdge[],
  dismissedIds: ReadonlySet<string>,
  acknowledgedHandoffIds: ReadonlySet<string>
): { softEdges: ChatRelationEdge[]; suggestions: SoftSuggestion[] } {
  const softEdges: ChatRelationEdge[] = [];
  const suggestions: SoftSuggestion[] = [];
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const existingPairKinds = new Set(
    existingEdges.map((e) => `${e.fromId}->${e.toId}:${e.kind}`)
  );
  const existingPairAny = new Set(
    existingEdges.flatMap((e) => [`${e.fromId}->${e.toId}`, `${e.toId}->${e.fromId}`])
  );

  // 1. Spin-off promotion suggestions (high drift + sustained work while still attached to Chat 0)
  for (const node of nodes) {
    if (
      node.role !== 'anchor' &&
      node.role !== 'spinoff' &&
      node.role !== 'tangent' &&
      node.role !== 'dead_end' &&
      !node.quarantined &&
      node.driftScore >= 65 &&
      (node.messageCount >= 4 || node.touchedFiles.length >= 2)
    ) {
      const sugId = `sug-spinoff-${node.id}`;
      if (!dismissedIds.has(sugId)) {
        const anchor = nodeById.get(node.anchorId);
        suggestions.push({
          id: sugId,
          kind: 'promote_spinoff',
          sourceChatId: node.id,
          targetChatId: anchor?.id,
          reason: `Drifted ${node.driftScore}% from "${anchor?.title ?? 'Chat 0'}" across ${node.repoId} — promote to its own project?`,
          confidence: Math.min(0.95, 0.55 + (node.driftScore - 60) / 100),
        });
      }
    }

    // 2. Yak-shave / off-topic quarantine suggestions
    if (
      node.role !== 'anchor' &&
      node.role !== 'spinoff' &&
      node.role !== 'dead_end' &&
      !node.quarantined &&
      ((node.yakShaveDepth >= 2 && node.driftScore >= 58) ||
        (node.role === 'tangent' && !node.quarantined))
    ) {
      const sugId = `sug-quarantine-${node.id}`;
      if (!dismissedIds.has(sugId)) {
        suggestions.push({
          id: sugId,
          kind: 'quarantine_tangent',
          sourceChatId: node.id,
          targetChatId: node.anchorId,
          reason:
            node.yakShaveDepth >= 2
              ? `Depth-${node.yakShaveDepth} side-quest (${node.driftScore}% drift) — park in quiet margin to keep Chat 0 focused?`
              : `Off-topic tangent (${node.driftScore}% drift) — park in quiet margin?`,
          confidence: 0.84,
        });
      }
    }
  }

  // 3. Soft relationship wires between unlinked chats (serves / continues / supersedes)
  const anchors = nodes.filter((n) => n.role === 'anchor');
  for (const node of nodes) {
    // Retry / supersede suggestion for failed or dead-end chats
    if (node.status === 'failed' || node.role === 'dead_end') {
      for (const candidate of nodes) {
        if (candidate.id === node.id || candidate.role === 'anchor') continue;
        if (candidate.startedMinutesAgo >= node.startedMinutesAgo) continue;
        if (existingPairKinds.has(`${candidate.id}->${node.id}:supersedes`)) continue;
        const sim = jaccardSimilarity(
          extractTopicTokens(`${node.title} ${node.summary}`),
          extractTopicTokens(`${candidate.title} ${candidate.summary}`)
        );
        const sharedFiles = node.touchedFiles.filter((f) =>
          candidate.touchedFiles.includes(f)
        );
        if (sim >= 0.28 || sharedFiles.length > 0) {
          const sugId = `sug-supersede-${candidate.id}-${node.id}`;
          if (!dismissedIds.has(sugId)) {
            const reason =
              sharedFiles.length > 0
                ? `"${candidate.title}" edits ${sharedFiles[0]} after "${node.title}" stalled — mark as retry superseding it?`
                : `"${candidate.title}" overlaps ${Math.round(sim * 100)}% with failed "${node.title}" — mark as retry?`;
            suggestions.push({
              id: sugId,
              kind: 'link',
              sourceChatId: candidate.id,
              targetChatId: node.id,
              proposedEdgeKind: 'supersedes',
              reason,
              confidence: Math.min(0.92, 0.55 + sim),
              sharedFiles,
            });
            softEdges.push({
              id: `soft-${sugId}`,
              fromId: candidate.id,
              toId: node.id,
              kind: 'supersedes',
              confirmed: false,
              confidence: Math.min(0.92, 0.55 + sim),
              label: 'Suggested retry',
              reason,
              sharedFiles,
            });
          }
          break;
        }
      }
    }

    // Continuation after token cap
    if (node.hitTokenCap) {
      for (const next of nodes) {
        if (next.id === node.id) continue;
        if (next.startedMinutesAgo >= node.startedMinutesAgo) continue;
        if (existingPairKinds.has(`${node.id}->${next.id}:continues`)) continue;
        const sharedFiles = node.touchedFiles.filter((f) => next.touchedFiles.includes(f));
        const sim = jaccardSimilarity(
          extractTopicTokens(`${node.title} ${node.summary}`),
          extractTopicTokens(`${next.title} ${next.summary}`)
        );
        if (sharedFiles.length > 0 || sim >= 0.25) {
          const sugId = `sug-continue-${node.id}-${next.id}`;
          if (!dismissedIds.has(sugId)) {
            const reason = `"${node.title}" hit token cap before "${next.title}" resumed on the same topic — link as handoff?`;
            suggestions.push({
              id: sugId,
              kind: 'link',
              sourceChatId: node.id,
              targetChatId: next.id,
              proposedEdgeKind: 'continues',
              reason,
              confidence: 0.86,
              sharedFiles,
            });
            softEdges.push({
              id: `soft-${sugId}`,
              fromId: node.id,
              toId: next.id,
              kind: 'continues',
              confirmed: false,
              confidence: 0.86,
              label: 'Suggested handoff',
              reason,
              sharedFiles,
            });
          }
          break;
        }
      }
    }

    // Unlinked orphan chat that strongly overlaps an Anchor Chat 0 -> suggest serves
    if (node.role !== 'anchor' && !existingPairAny.has(`${node.id}->${node.anchorId}`)) {
      const bestAnchor = anchors
        .filter((a) => a.id !== node.id)
        .map((a) => ({
          anchor: a,
          sim: jaccardSimilarity(
            extractTopicTokens(`${a.title} ${a.summary}`),
            extractTopicTokens(`${node.title} ${node.summary}`)
          ),
          shared: node.touchedFiles.filter((f) => a.touchedFiles.includes(f)),
        }))
        .sort((x, y) => y.sim + y.shared.length * 0.3 - (x.sim + x.shared.length * 0.3))[0];

      if (bestAnchor && (bestAnchor.sim >= 0.22 || bestAnchor.shared.length > 0)) {
        const sugId = `sug-serves-${node.id}-${bestAnchor.anchor.id}`;
        if (!dismissedIds.has(sugId)) {
          const reason =
            bestAnchor.shared.length > 0
              ? `Touches ${bestAnchor.shared[0]} from Chat 0 "${bestAnchor.anchor.title}" — link as helper?`
              : `${Math.round(bestAnchor.sim * 100)}% topic match with Chat 0 "${bestAnchor.anchor.title}" — link as helper?`;
          suggestions.push({
            id: sugId,
            kind: 'link',
            sourceChatId: node.id,
            targetChatId: bestAnchor.anchor.id,
            proposedEdgeKind: 'serves',
            reason,
            confidence: Math.min(0.9, 0.5 + bestAnchor.sim),
            sharedFiles: bestAnchor.shared,
          });
          softEdges.push({
            id: `soft-${sugId}`,
            fromId: node.id,
            toId: bestAnchor.anchor.id,
            kind: 'serves',
            confirmed: false,
            confidence: Math.min(0.9, 0.5 + bestAnchor.sim),
            label: 'Suggested helper',
            reason,
            sharedFiles: bestAnchor.shared,
          });
        }
      }
    }
  }

  // 4. 24h file handoff injection suggestions (only for unacknowledged active contacts)
  for (const edge of existingEdges) {
    if (edge.kind !== 'file_handoff_24h') continue;
    const sugId = `sug-handoff-${edge.fromId}-${edge.toId}`;
    if (dismissedIds.has(sugId) || acknowledgedHandoffIds.has(edge.id)) continue;
    const later = nodeById.get(edge.toId);
    const prior = nodeById.get(edge.fromId);
    if (!later || !prior) continue;
    if (later.status === 'done' || later.quarantined || later.role === 'dead_end') continue;
    suggestions.push({
      id: sugId,
      kind: 'inject_handoff',
      sourceChatId: prior.id,
      targetChatId: later.id,
      proposedEdgeKind: 'file_handoff_24h',
      reason: `24h file contact on ${(edge.sharedFiles ?? []).slice(0, 2).join(', ')} — inject 1-line handoff note into "${later.title}" to cut rediscovery?`,
      confidence: 0.91,
      handoffNote: edge.handoffNote,
      sharedFiles: edge.sharedFiles,
    });
  }

  return { softEdges, suggestions };
}

// ---------------------------------------------------------------------------
// Live Conversation & Board Adaptation
// ---------------------------------------------------------------------------

function mapLineJobStatus(job: LineJob): ChatStatus {
  if (job.state === 'needs_you') return 'needs_you';
  if (job.state === 'running') return 'running';
  if (job.state === 'queued') return 'queued';
  return 'done';
}

function mapConversationToNode(
  conv: WorkspaceConversation,
  projectName: string,
  runningConversationId: string | null,
  anchorId: string,
  isAnchor: boolean
): ChatNode {
  const nowMs = Date.now();
  const createdMs = Date.parse(conv.createdAt) || nowMs;
  const updatedMs = Date.parse(conv.updatedAt) || createdMs;
  const startedMinutesAgo = Math.max(1, Math.round((nowMs - createdMs) / 60000));
  const lastActiveMinutesAgo = Math.max(0, Math.round((nowMs - updatedMs) / 60000));
  const durationMinutes = Math.max(2, startedMinutesAgo - lastActiveMinutesAgo + 3);

  const lastAssistant = [...conv.messages].reverse().find((m) => m.role === 'assistant');
  const lastUser = [...conv.messages].reverse().find((m) => m.role === 'user');
  const combinedDiff = conv.messages
    .map((m) => m.coreRun?.winner?.diff || m.execution?.diff || '')
    .filter(Boolean)
    .join('\n');
  const combinedText = conv.messages
    .slice(-8)
    .map((m) => m.content)
    .join('\n');

  const touchedFiles = extractFilesFromDiffAndText(combinedDiff, combinedText);
  const diffStats = combinedDiff ? computeDiffStats(combinedDiff) : null;
  const isStreaming =
    runningConversationId === conv.id || Boolean(lastAssistant?.streaming);
  const hasError = Boolean(lastAssistant?.error);
  const hitTokenCap =
    /token cap|context (?:limit|full)|step cap|max tokens/i.test(combinedText);

  const verification = lastAssistant?.execution?.verification?.status;
  const checkVerdict: CheckVerdict = isStreaming
    ? 'running'
    : verification === 'verified' || verification === 'signed'
      ? 'proven'
      : verification === 'rejected' || hasError
        ? 'rejected'
        : lastAssistant
          ? 'passed'
          : 'none';

  const status: ChatStatus = isStreaming
    ? 'running'
    : hasError || verification === 'rejected'
      ? 'failed'
      : lastAssistant
        ? 'done'
        : 'paused';

  const summary = (
    lastAssistant?.content ||
    lastUser?.content ||
    conv.title ||
    'Active conversation'
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);

  return {
    id: `conv-${conv.id}`,
    conversationId: conv.id,
    title: conv.title || 'Untitled chat',
    repoId: projectName || 'workspace',
    agent: lastAssistant?.execution?.agent || 'claude',
    role: isAnchor ? 'anchor' : 'helper',
    anchorId: isAnchor ? `conv-${conv.id}` : anchorId,
    parentChatId: isAnchor ? null : anchorId,
    status,
    stage: isStreaming ? 'do' : status === 'failed' ? 'check' : 'you',
    checkVerdict,
    driftScore: 0,
    driftBand: 'core',
    driftSignals: [],
    yakShaveDepth: isAnchor ? 0 : 1,
    quarantined: conv.archived,
    touchedFiles,
    startedMinutesAgo,
    lastActiveMinutesAgo,
    durationMinutes,
    messageCount: conv.messages.length,
    hitTokenCap,
    summary,
    diffPreview: combinedDiff || undefined,
    liveSyncState: isStreaming ? 'streaming' : hasError ? 'error' : 'synced',
    liveDiffStats:
      diffStats && diffStats.files > 0
        ? {
            added: diffStats.additions,
            removed: diffStats.deletions,
            files: diffStats.files,
          }
        : undefined,
  };
}

export function buildChatRelationGraph(params: {
  sampleGraph: ChatRelationGraph;
  lineData?: LineData;
  boardPayloads?: readonly BoardProjectPayload[];
  conversations?: readonly WorkspaceConversation[];
  projects?: readonly WorkspaceProject[];
  liveAvailable?: boolean;
  runningConversationId?: string | null;
  overlay?: ChatRelationOverlay;
}): ChatRelationGraph {
  const {
    sampleGraph,
    lineData,
    boardPayloads = [],
    conversations = [],
    projects = [],
    liveAvailable = false,
    runningConversationId = null,
    overlay = createEmptyChatRelationOverlay(),
  } = params;

  const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
  const meaningfulLiveConvs = conversations.filter(
    (c) => c.messages.length > 0 || !c.archived
  );
  const liveJobs: LineJob[] =
    liveAvailable && lineData?.available
      ? lineData.projects.flatMap((p) => p.jobs)
      : [];

  const useLive =
    (liveAvailable && (liveJobs.length > 0 || meaningfulLiveConvs.length >= 2)) ||
    meaningfulLiveConvs.filter((c) => c.messages.length > 0).length >= 2;

  let baseNodes: ChatNode[] = [];
  let baseEdges: ChatRelationEdge[] = [];
  const source: 'live' | 'sample' = useLive ? 'live' : 'sample';

  if (useLive) {
    // Group conversations by project; earliest active conversation per project becomes Chat 0 anchor
    const convsSorted = [...meaningfulLiveConvs].sort(
      (a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0)
    );
    const projectAnchors = new Map<string, string>();
    for (const conv of convsSorted) {
      const repo = projectNameById.get(conv.projectId) || conv.projectId || 'workspace';
      const existingAnchor = projectAnchors.get(repo);
      const nodeId = `conv-${conv.id}`;
      const isAnchor = !existingAnchor;
      if (isAnchor) projectAnchors.set(repo, nodeId);
      const node = mapConversationToNode(
        conv,
        repo,
        runningConversationId,
        existingAnchor ?? nodeId,
        isAnchor
      );
      baseNodes.push(node);
      if (!isAnchor && existingAnchor) {
        baseEdges.push({
          id: `live-serves-${node.id}-${existingAnchor}`,
          fromId: node.id,
          toId: existingAnchor,
          kind: 'serves',
          confirmed: true,
        });
      }
    }

    // Merge live Line / Board jobs that aren't already represented
    const boardJobById = new Map<string, BoardJobItem>();
    for (const bp of boardPayloads) {
      for (const j of bp.jobs ?? []) {
        boardJobById.set(j.id, j);
      }
    }
    const existingIds = new Set(baseNodes.map((n) => n.id));
    for (const job of liveJobs) {
      if (existingIds.has(job.id) || existingIds.has(`conv-${job.id}`)) continue;
      const bJob = boardJobById.get(job.id);
      const repo = bJob?.repo || job.project || 'workspace';
      const anchorId = projectAnchors.get(repo) ?? job.id;
      const isAnchor = !projectAnchors.has(repo);
      if (isAnchor) projectAnchors.set(repo, job.id);
      baseNodes.push({
        id: job.id,
        conversationId: job.id,
        title: job.title,
        repoId: repo,
        worktree: bJob?.worktree,
        agent: job.agent,
        role: isAnchor ? 'anchor' : 'helper',
        anchorId,
        parentChatId: isAnchor ? null : anchorId,
        status: mapLineJobStatus(job),
        stage: job.step,
        checkVerdict: job.state === 'finished' ? 'passed' : 'none',
        driftScore: 0,
        driftBand: 'core',
        driftSignals: [],
        yakShaveDepth: isAnchor ? 0 : 1,
        quarantined: false,
        touchedFiles: bJob?.files ?? [],
        startedMinutesAgo: Math.max(2, job.minutes + 10),
        lastActiveMinutesAgo: Math.max(0, job.minutes),
        durationMinutes: Math.max(5, job.minutes + 5),
        messageCount: 2,
        summary: job.summary || job.note || job.title,
        needsYouQuestion: job.question,
      });
      if (!isAnchor) {
        baseEdges.push({
          id: `live-serves-${job.id}-${anchorId}`,
          fromId: job.id,
          toId: anchorId,
          kind: 'serves',
          confirmed: true,
        });
      }
    }
  } else {
    baseNodes = sampleGraph.nodes.map((n) => ({
      ...n,
      touchedFiles: [...n.touchedFiles],
      driftSignals: [...n.driftSignals],
    }));
    baseEdges = sampleGraph.edges.map((e) => ({
      ...e,
      sharedFiles: e.sharedFiles ? [...e.sharedFiles] : undefined,
    }));
  }

  // Sync live conversations into any matching nodes (e.g., spawned or linked conversations in sample mode)
  const convById = new Map(conversations.map((c) => [c.id, c]));

  // Add overlay chats
  const nodeMap = new Map<string, ChatNode>();
  for (const n of baseNodes) nodeMap.set(n.id, n);
  for (const added of overlay.addedChats) {
    nodeMap.set(added.id, {
      ...added,
      touchedFiles: [...added.touchedFiles],
      driftSignals: [...added.driftSignals],
    });
  }

  // Apply patches & live conversation telemetry
  const patchedNodes: ChatNode[] = [];
  for (const rawNode of nodeMap.values()) {
    const patch = overlay.nodePatches[rawNode.id];
    let node: ChatNode = patch
      ? {
          ...rawNode,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.role !== undefined ? { role: patch.role } : {}),
          ...(patch.anchorId !== undefined ? { anchorId: patch.anchorId } : {}),
          ...(patch.parentChatId !== undefined ? { parentChatId: patch.parentChatId } : {}),
          ...(patch.originAnchorId !== undefined
            ? { originAnchorId: patch.originAnchorId }
            : {}),
          ...(patch.quarantined !== undefined ? { quarantined: patch.quarantined } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.repoId !== undefined ? { repoId: patch.repoId } : {}),
          ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
          ...(patch.conversationId !== undefined
            ? { conversationId: patch.conversationId }
            : {}),
          ...(patch.needsYouQuestion !== undefined
            ? { needsYouQuestion: patch.needsYouQuestion }
            : {}),
        }
      : { ...rawNode };

    const linkedConv = node.conversationId ? convById.get(node.conversationId) : undefined;
    if (linkedConv) {
      const lastAssistant = [...linkedConv.messages]
        .reverse()
        .find((m) => m.role === 'assistant');
      const isStreaming =
        runningConversationId === linkedConv.id || Boolean(lastAssistant?.streaming);
      const combinedDiff = linkedConv.messages
        .map((m) => m.coreRun?.winner?.diff || m.execution?.diff || '')
        .filter(Boolean)
        .join('\n');
      const diffStats = combinedDiff ? computeDiffStats(combinedDiff) : null;
      const extractedFiles = extractFilesFromDiffAndText(
        combinedDiff,
        linkedConv.messages.map((m) => m.content).join('\n')
      );
      node = {
        ...node,
        messageCount: Math.max(node.messageCount, linkedConv.messages.length),
        touchedFiles:
          extractedFiles.length > 0
            ? Array.from(new Set([...node.touchedFiles, ...extractedFiles]))
            : node.touchedFiles,
        diffPreview: combinedDiff || node.diffPreview,
        liveSyncState: isStreaming
          ? 'streaming'
          : lastAssistant?.error
            ? 'error'
            : 'synced',
        liveDiffStats:
          diffStats && diffStats.files > 0
            ? {
                added: diffStats.additions,
                removed: diffStats.deletions,
                files: diffStats.files,
              }
            : node.liveDiffStats,
        status: isStreaming
          ? 'running'
          : lastAssistant?.error
            ? 'failed'
            : node.status,
      };
    }

    patchedNodes.push(node);
  }

  // Recompute yak-shave depth & drift relative to each node's anchor
  const patchedById = new Map(patchedNodes.map((n) => [n.id, n]));
  const finalNodes = patchedNodes.map((node) => {
    const breadcrumb = computeYakShaveBreadcrumb(node.id, patchedById);
    const yakShaveDepth = node.role === 'anchor' ? 0 : Math.max(1, breadcrumb.length - 1);
    const resolvedAnchorId =
      node.role === 'anchor'
        ? node.id
        : patchedById.has(node.anchorId)
          ? node.anchorId
          : breadcrumb[0]?.id ?? node.id;
    const anchor = patchedById.get(resolvedAnchorId);
    const override = overlay.nodePatches[node.id]?.driftOverride;
    const drift = computeChatDrift(
      { ...node, anchorId: resolvedAnchorId },
      anchor,
      yakShaveDepth,
      override
    );
    return {
      ...node,
      anchorId: resolvedAnchorId,
      yakShaveDepth,
      driftScore: drift.score,
      driftBand: drift.band,
      driftSignals: drift.signals,
    };
  });

  const validNodeIds = new Set(finalNodes.map((n) => n.id));
  const removedEdgeSet = new Set(overlay.removedEdgeIds);

  // Combine base edges + overlay confirmed edges + auto 24h file handoffs
  const edgeById = new Map<string, ChatRelationEdge>();
  for (const e of baseEdges) {
    if (!removedEdgeSet.has(e.id) && validNodeIds.has(e.fromId) && validNodeIds.has(e.toId)) {
      edgeById.set(e.id, e);
    }
  }
  for (const e of overlay.confirmedEdges) {
    if (!removedEdgeSet.has(e.id) && validNodeIds.has(e.fromId) && validNodeIds.has(e.toId)) {
      edgeById.set(e.id, { ...e, confirmed: true });
    }
  }
  for (const handoff of detectFileHandoffs24h(finalNodes)) {
    if (!removedEdgeSet.has(handoff.id) && !edgeById.has(handoff.id)) {
      edgeById.set(handoff.id, handoff);
    }
  }

  const confirmedEdges = Array.from(edgeById.values());
  const dismissedSet = new Set(overlay.dismissedSuggestionIds);
  const ackedHandoffs = new Set(overlay.acknowledgedHandoffIds);

  const { softEdges, suggestions } = inferSoftSuggestions(
    finalNodes,
    confirmedEdges,
    dismissedSet,
    ackedHandoffs
  );

  // Build Anchor Chat 0 clusters
  const anchors = finalNodes.filter((n) => n.role === 'anchor');
  const clusters: ChatCluster[] = anchors.map((anchor) => {
    const members = finalNodes.filter((n) => n.anchorId === anchor.id);
    return {
      anchorId: anchor.id,
      title: anchor.title,
      repoId: anchor.repoId,
      memberCount: members.length,
      helperCount: members.filter(
        (m) => m.id !== anchor.id && !m.quarantined && m.driftBand !== 'margin'
      ).length,
      driftingCount: members.filter(
        (m) => m.id !== anchor.id && m.driftBand === 'spinoff_zone'
      ).length,
      marginCount: members.filter((m) => m.driftBand === 'margin').length,
      isSpinoffProject: Boolean(anchor.originAnchorId),
    };
  });

  const foldBacks = [...(useLive ? [] : sampleGraph.foldBacks), ...overlay.foldBacks];

  return {
    clusters,
    nodes: finalNodes,
    edges: [...confirmedEdges, ...softEdges],
    suggestions,
    foldBacks,
    source,
  };
}

// ---------------------------------------------------------------------------
// Pure Graph Mutations (All Undoable)
// ---------------------------------------------------------------------------

export function spawnLinkedChatInOverlay(
  overlay: ChatRelationOverlay,
  parentChat: ChatNode,
  spec: SpawnChatSpec,
  newId: string
): ChatRelationOverlay {
  const edgeKind: ChatEdgeKind =
    spec.role === 'continuation'
      ? 'continues'
      : spec.role === 'retry'
        ? 'supersedes'
        : spec.role === 'competitor'
          ? 'competes_with'
          : 'serves';

  const anchorId = parentChat.role === 'anchor' ? parentChat.id : parentChat.anchorId;

  const created: ChatNode = {
    id: newId,
    conversationId: spec.conversationId,
    title: spec.title.trim() || 'New child chat',
    repoId: spec.repoId.trim() || parentChat.repoId,
    agent: spec.agent || parentChat.agent || 'claude',
    role: spec.role,
    anchorId,
    parentChatId: parentChat.id,
    status: 'running',
    stage: 'do',
    checkVerdict: 'none',
    driftScore: spec.role === 'continuation' ? 12 : 18,
    driftBand: 'core',
    driftSignals: [`Spawned from "${parentChat.title}"`],
    yakShaveDepth: parentChat.yakShaveDepth + 1,
    quarantined: false,
    touchedFiles: [],
    startedMinutesAgo: 1,
    lastActiveMinutesAgo: 0,
    durationMinutes: 1,
    messageCount: 1,
    summary: spec.summary?.trim() || `Spawned as ${CHAT_ROLE_LABELS[spec.role]} for "${parentChat.title}".`,
    manual: true,
  };

  // Edge direction: helper/retry/competitor -> parent (or parent -> continuation)
  const fromId = edgeKind === 'continues' ? parentChat.id : newId;
  const toId = edgeKind === 'continues' ? newId : parentChat.id;

  const newEdge: ChatRelationEdge = {
    id: `edge-${edgeKind}-${fromId}-${toId}`,
    fromId,
    toId,
    kind: edgeKind,
    confirmed: true,
    label: CHAT_EDGE_LABELS[edgeKind],
    manual: true,
  };

  const nextPatches = { ...overlay.nodePatches };
  // If spawning a fresh retry, mark the failed/prior chat as dead_end
  if (spec.role === 'retry' && parentChat.role !== 'anchor') {
    nextPatches[parentChat.id] = {
      ...nextPatches[parentChat.id],
      role: 'dead_end',
      quarantined: true,
    };
  }

  return {
    ...overlay,
    addedChats: [...overlay.addedChats, created],
    confirmedEdges: [...overlay.confirmedEdges, newEdge],
    nodePatches: nextPatches,
  };
}

export function foldBackChatInOverlay(
  overlay: ChatRelationOverlay,
  sourceChat: ChatNode,
  targetAnchorId: string,
  note: string,
  nowIso = new Date().toISOString()
): ChatRelationOverlay {
  const edgeId = `edge-returns-${sourceChat.id}-${targetAnchorId}`;
  const existing = overlay.confirmedEdges.some((e) => e.id === edgeId);
  const newEdge: ChatRelationEdge = {
    id: edgeId,
    fromId: sourceChat.id,
    toId: targetAnchorId,
    kind: 'returns_to',
    confirmed: true,
    label: 'Folded back',
    reason: note,
    manual: true,
  };

  const record: FoldBackRecord = {
    id: `fold-${sourceChat.id}-${Date.now().toString(36)}`,
    fromChatId: sourceChat.id,
    toChatId: targetAnchorId,
    note: note.trim(),
    createdAt: nowIso,
  };

  return {
    ...overlay,
    confirmedEdges: existing
      ? overlay.confirmedEdges.map((e) => (e.id === edgeId ? newEdge : e))
      : [...overlay.confirmedEdges, newEdge],
    foldBacks: [...overlay.foldBacks, record],
    nodePatches: {
      ...overlay.nodePatches,
      [sourceChat.id]: {
        ...overlay.nodePatches[sourceChat.id],
        status: 'done',
      },
    },
  };
}

export function graduateSpinoffInOverlay(
  overlay: ChatRelationOverlay,
  chat: ChatNode
): ChatRelationOverlay {
  const originAnchorId = chat.anchorId !== chat.id ? chat.anchorId : chat.originAnchorId ?? null;
  const edgeId = originAnchorId
    ? `edge-spinoff-${originAnchorId}-${chat.id}`
    : null;

  const newEdges = [...overlay.confirmedEdges];
  if (originAnchorId && edgeId && !newEdges.some((e) => e.id === edgeId)) {
    newEdges.push({
      id: edgeId,
      fromId: originAnchorId,
      toId: chat.id,
      kind: 'spun_off_from',
      confirmed: true,
      label: 'Spun off project',
      reason: `Graduated from Chat 0 after ${chat.driftScore}% divergence`,
      manual: true,
    });
  }

  return {
    ...overlay,
    confirmedEdges: newEdges,
    dismissedSuggestionIds: Array.from(
      new Set([...overlay.dismissedSuggestionIds, `sug-spinoff-${chat.id}`])
    ),
    nodePatches: {
      ...overlay.nodePatches,
      [chat.id]: {
        ...overlay.nodePatches[chat.id],
        role: 'anchor',
        anchorId: chat.id,
        parentChatId: null,
        originAnchorId,
        quarantined: false,
      },
    },
  };
}

export function toggleQuarantineInOverlay(
  overlay: ChatRelationOverlay,
  chatIds: readonly string[],
  quarantined: boolean
): ChatRelationOverlay {
  const nextPatches = { ...overlay.nodePatches };
  const nextDismissed = new Set(overlay.dismissedSuggestionIds);
  for (const id of chatIds) {
    nextPatches[id] = {
      ...nextPatches[id],
      quarantined,
      ...(quarantined ? { role: nextPatches[id]?.role === 'dead_end' ? 'dead_end' : 'tangent' } : {}),
    };
    if (quarantined) nextDismissed.add(`sug-quarantine-${id}`);
  }
  return {
    ...overlay,
    nodePatches: nextPatches,
    dismissedSuggestionIds: Array.from(nextDismissed),
  };
}

export function acceptSuggestionInOverlay(
  overlay: ChatRelationOverlay,
  suggestion: SoftSuggestion,
  graph: ChatRelationGraph
): ChatRelationOverlay {
  const sourceNode = graph.nodes.find((n) => n.id === suggestion.sourceChatId);
  if (suggestion.kind === 'promote_spinoff' && sourceNode) {
    return graduateSpinoffInOverlay(overlay, sourceNode);
  }
  if (suggestion.kind === 'quarantine_tangent') {
    return toggleQuarantineInOverlay(overlay, [suggestion.sourceChatId], true);
  }
  if (suggestion.kind === 'inject_handoff') {
    const handoffEdgeId = `auto-handoff-${suggestion.sourceChatId}-${suggestion.targetChatId ?? ''}`;
    return {
      ...overlay,
      acknowledgedHandoffIds: Array.from(
        new Set([...overlay.acknowledgedHandoffIds, handoffEdgeId])
      ),
      dismissedSuggestionIds: Array.from(
        new Set([...overlay.dismissedSuggestionIds, suggestion.id])
      ),
    };
  }
  if (suggestion.kind === 'link' && suggestion.targetChatId && suggestion.proposedEdgeKind) {
    const edge: ChatRelationEdge = {
      id: `edge-${suggestion.proposedEdgeKind}-${suggestion.sourceChatId}-${suggestion.targetChatId}`,
      fromId: suggestion.sourceChatId,
      toId: suggestion.targetChatId,
      kind: suggestion.proposedEdgeKind,
      confirmed: true,
      label: CHAT_EDGE_LABELS[suggestion.proposedEdgeKind],
      reason: suggestion.reason,
      sharedFiles: suggestion.sharedFiles,
      manual: true,
    };
    const nextPatches = { ...overlay.nodePatches };
    if (suggestion.proposedEdgeKind === 'serves') {
      const target = graph.nodes.find((n) => n.id === suggestion.targetChatId);
      nextPatches[suggestion.sourceChatId] = {
        ...nextPatches[suggestion.sourceChatId],
        parentChatId: suggestion.targetChatId,
        anchorId: target?.anchorId ?? suggestion.targetChatId,
      };
    } else if (suggestion.proposedEdgeKind === 'supersedes') {
      nextPatches[suggestion.targetChatId] = {
        ...nextPatches[suggestion.targetChatId],
        role: 'dead_end',
        quarantined: true,
      };
      nextPatches[suggestion.sourceChatId] = {
        ...nextPatches[suggestion.sourceChatId],
        role: 'retry',
      };
    } else if (suggestion.proposedEdgeKind === 'continues') {
      nextPatches[suggestion.targetChatId] = {
        ...nextPatches[suggestion.targetChatId],
        role: 'continuation',
        parentChatId: suggestion.sourceChatId,
      };
    }

    return {
      ...overlay,
      confirmedEdges: [
        ...overlay.confirmedEdges.filter((e) => e.id !== edge.id),
        edge,
      ],
      dismissedSuggestionIds: Array.from(
        new Set([...overlay.dismissedSuggestionIds, suggestion.id])
      ),
      nodePatches: nextPatches,
    };
  }
  return overlay;
}

export function dismissSuggestionInOverlay(
  overlay: ChatRelationOverlay,
  suggestionId: string
): ChatRelationOverlay {
  if (overlay.dismissedSuggestionIds.includes(suggestionId)) return overlay;
  return {
    ...overlay,
    dismissedSuggestionIds: [...overlay.dismissedSuggestionIds, suggestionId],
  };
}

export function addManualRelationEdge(
  overlay: ChatRelationOverlay,
  fromId: string,
  toId: string,
  kind: ChatEdgeKind,
  label?: string
): ChatRelationOverlay {
  if (fromId === toId) return overlay;
  const id = `manual-${kind}-${fromId}-${toId}`;
  const edge: ChatRelationEdge = {
    id,
    fromId,
    toId,
    kind,
    confirmed: true,
    label: label || CHAT_EDGE_LABELS[kind],
    manual: true,
  };
  return {
    ...overlay,
    removedEdgeIds: overlay.removedEdgeIds.filter((r) => r !== id),
    confirmedEdges: [...overlay.confirmedEdges.filter((e) => e.id !== id), edge],
  };
}

export function removeRelationEdge(
  overlay: ChatRelationOverlay,
  edgeId: string
): ChatRelationOverlay {
  return {
    ...overlay,
    confirmedEdges: overlay.confirmedEdges.filter((e) => e.id !== edgeId),
    removedEdgeIds: Array.from(new Set([...overlay.removedEdgeIds, edgeId])),
  };
}

export function reparentChatInOverlay(
  overlay: ChatRelationOverlay,
  graph: ChatRelationGraph,
  chatId: string,
  newParentId: string
): { ok: boolean; overlay: ChatRelationOverlay; error?: string } {
  if (chatId === newParentId) {
    return { ok: false, overlay, error: 'Cannot parent a chat to itself.' };
  }
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const child = nodeById.get(chatId);
  const newParent = nodeById.get(newParentId);
  if (!child || !newParent) {
    return { ok: false, overlay, error: 'Chat not found.' };
  }
  // Cycle check: walk ancestors of newParent
  const chain = computeYakShaveBreadcrumb(newParentId, nodeById);
  if (chain.some((n) => n.id === chatId)) {
    return { ok: false, overlay, error: 'Cannot create a circular parent chain.' };
  }

  const nextAnchorId = newParent.role === 'anchor' ? newParent.id : newParent.anchorId;
  const edgeId = `manual-serves-${chatId}-${newParentId}`;
  const nextEdges = [
    ...overlay.confirmedEdges.filter(
      (e) => !(e.fromId === chatId && e.kind === 'serves')
    ),
    {
      id: edgeId,
      fromId: chatId,
      toId: newParentId,
      kind: 'serves' as const,
      confirmed: true,
      label: 'Serves',
      manual: true,
    },
  ];

  return {
    ok: true,
    overlay: {
      ...overlay,
      confirmedEdges: nextEdges,
      nodePatches: {
        ...overlay.nodePatches,
        [chatId]: {
          ...overlay.nodePatches[chatId],
          role: child.role === 'anchor' ? 'helper' : child.role,
          parentChatId: newParentId,
          anchorId: nextAnchorId,
        },
      },
    },
  };
}

export function setChatRoleInOverlay(
  overlay: ChatRelationOverlay,
  chatId: string,
  role: ChatRole
): ChatRelationOverlay {
  const isAnchor = role === 'anchor';
  const isMargin = role === 'tangent' || role === 'dead_end';
  return {
    ...overlay,
    nodePatches: {
      ...overlay.nodePatches,
      [chatId]: {
        ...overlay.nodePatches[chatId],
        role,
        ...(isAnchor ? { anchorId: chatId, parentChatId: null, quarantined: false } : {}),
        ...(isMargin ? { quarantined: true } : {}),
      },
    },
  };
}

export function setNodeOffsetInOverlay(
  overlay: ChatRelationOverlay,
  chatId: string,
  dx: number,
  dy: number
): ChatRelationOverlay {
  return {
    ...overlay,
    nodeOffsets: {
      ...overlay.nodeOffsets,
      [chatId]: { dx: Math.round(dx), dy: Math.round(dy) },
    },
  };
}

export function toggleAnchorCollapsedInOverlay(
  overlay: ChatRelationOverlay,
  anchorId: string
): ChatRelationOverlay {
  const exists = overlay.collapsedAnchorIds.includes(anchorId);
  return {
    ...overlay,
    collapsedAnchorIds: exists
      ? overlay.collapsedAnchorIds.filter((id) => id !== anchorId)
      : [...overlay.collapsedAnchorIds, anchorId],
  };
}

// ---------------------------------------------------------------------------
// Filtering & 4-Lens Pure Layout Engines
// ---------------------------------------------------------------------------

export function filterChatRelationGraph(
  graph: ChatRelationGraph,
  scope: ChatScopeFilter,
  collapsedAnchorIds: readonly string[] = []
): ChatRelationGraph {
  const collapsedSet = new Set(collapsedAnchorIds);
  const q = scope.query.trim().toLowerCase();

  const visibleNodes = graph.nodes.filter((node) => {
    if (scope.anchorId && node.anchorId !== scope.anchorId) return false;
    if (scope.repoId && node.repoId !== scope.repoId) return false;
    if (scope.roleFilter !== 'all' && node.role !== scope.roleFilter) return false;
    if (scope.needsYouOnly && node.status !== 'needs_you') return false;
    if (scope.hideMargin && node.driftBand === 'margin') return false;
    if (collapsedSet.has(node.anchorId) && node.id !== node.anchorId) return false;
    if (q) {
      const hay = `${node.title} ${node.repoId} ${node.summary} ${node.touchedFiles.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = graph.edges.filter((e) => {
    if (!visibleIds.has(e.fromId) || !visibleIds.has(e.toId)) return false;
    if (!scope.showSoftWires && !e.confirmed) return false;
    return true;
  });

  const visibleSuggestions = graph.suggestions.filter(
    (s) =>
      visibleIds.has(s.sourceChatId) &&
      (!s.targetChatId || visibleIds.has(s.targetChatId))
  );

  return {
    ...graph,
    nodes: visibleNodes,
    edges: visibleEdges,
    suggestions: visibleSuggestions,
  };
}

const CARD_W = 248;
const CARD_H = 104;
const ANCHOR_H = 112;

/**
 * Deduplicates visual wires for clean spatial reading:
 * - If a chat has both `serves` and `returns_to` to the same target, show only the single `returns_to` arc.
 * - Cross-cutting edges (`file_handoff_24h`, `competes_with`, `supersedes`, and unconfirmed soft edges)
 *   stay quiet until a connected chat is focused/hovered or `showAllCrossLinks` is toggled on.
 */
export function selectCleanDisplayEdges(
  edges: readonly ChatRelationEdge[],
  focusedChatId: string | null,
  showAllCrossLinks: boolean
): ChatRelationEdge[] {
  const returnsPairs = new Set(
    edges
      .filter((e) => e.kind === 'returns_to')
      .map((e) => `${e.fromId}->${e.toId}`)
  );

  const structuralKinds = new Set<ChatEdgeKind>([
    'serves',
    'returns_to',
    'continues',
    'spun_off_from',
  ]);

  return edges.filter((edge) => {
    if (edge.kind === 'serves' && returnsPairs.has(`${edge.fromId}->${edge.toId}`)) {
      return false;
    }
    if (!edge.confirmed) {
      return (
        showAllCrossLinks ||
        (focusedChatId !== null &&
          (edge.fromId === focusedChatId || edge.toId === focusedChatId))
      );
    }
    if (structuralKinds.has(edge.kind)) return true;
    if (showAllCrossLinks) return true;
    return (
      focusedChatId !== null &&
      (edge.fromId === focusedChatId || edge.toId === focusedChatId)
    );
  });
}

function computeBounds(
  nodes: readonly PositionedChatNode[],
  minW = 1040,
  minH = 480
): GraphBounds {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, maxX: minW, maxY: minH, width: minW, height: minH };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of nodes) {
    minX = Math.min(minX, p.x - 32);
    minY = Math.min(minY, p.y - 52);
    maxX = Math.max(maxX, p.x + p.width + 48);
    maxY = Math.max(maxY, p.y + p.height + 48);
  }
  const width = Math.max(minW, maxX - minX);
  const height = Math.max(minH, maxY - minY);
  return { minX, minY, maxX: minX + width, maxY: minY + height, width, height };
}

/**
 * Lens 1: Gravity & Drift Map (Calm, readable left-to-right flow)
 * - Col 0: Chat 0 Anchor (focal hub)
 * - Col 1: Direct orbit (active helpers, continuations, A/B serving Chat 0)
 * - Col 2: Diverged & Depth-2+ (spin-off candidates + nested branches aligned near parent Y)
 * - Col 3: Quiet Margin (parked tangents & superseded dead ends)
 */
export function layoutGravityDriftMap(
  graph: ChatRelationGraph,
  offsets: Record<string, { dx: number; dy: number }> = {}
): ChatLayoutResult {
  const COL_X = {
    anchor: 40,
    core: 360,
    spinoff_zone: 676,
    margin: 992,
  };

  const driftBands: DriftZoneBand[] = [
    {
      id: 'core',
      label: 'Serving Chat 0',
      hint: 'Helpers, handoffs & A/B',
      x: COL_X.core - 18,
      width: 284,
    },
    {
      id: 'supporting',
      label: 'Orbit & branches',
      hint: 'Aligned to parent',
      x: COL_X.core - 18,
      width: 284,
    },
    {
      id: 'spinoff_zone',
      label: 'Diverged & detours',
      hint: '65%+ drift · Spin off or park',
      x: COL_X.spinoff_zone - 18,
      width: 284,
    },
    {
      id: 'margin',
      label: 'Quiet margin',
      hint: 'Parked & superseded',
      x: COL_X.margin - 18,
      width: 284,
    },
  ];

  const anchorOrder = graph.nodes
    .filter((n) => n.role === 'anchor')
    .sort((a, b) => Number(Boolean(a.originAnchorId)) - Number(Boolean(b.originAnchorId)));
  const anchorIds = anchorOrder.map((a) => a.id);
  const orphanAnchors = Array.from(
    new Set(graph.nodes.map((n) => n.anchorId).filter((id) => !anchorIds.includes(id)))
  );
  const allClusterIds = [...anchorIds, ...orphanAnchors];

  const positioned: PositionedChatNode[] = [];
  const clusterBands: ClusterRowBand[] = [];
  let cursorY = 68;
  const GAP_Y = 24;

  for (const anchorId of allClusterIds) {
    const members = graph.nodes.filter((n) => n.anchorId === anchorId);
    if (members.length === 0) continue;

    const anchorNode = members.find((m) => m.id === anchorId) ?? members[0];
    const col1: ChatNode[] = [];
    const col2: ChatNode[] = [];
    const col3: ChatNode[] = [];

    for (const m of members) {
      if (m.id === anchorNode.id && m.role === 'anchor') continue;
      if (m.driftBand === 'margin' || m.quarantined) {
        col3.push(m);
      } else if (m.driftBand === 'spinoff_zone' || m.yakShaveDepth >= 2) {
        col2.push(m);
      } else {
        col1.push(m);
      }
    }

    col1.sort((a, b) => a.driftScore - b.driftScore);
    const maxStack = Math.max(1, col1.length, col2.length, col3.length);
    const rowHeight = Math.max(ANCHOR_H + 36, maxStack * (CARD_H + GAP_Y) + 12);

    clusterBands.push({
      anchorId,
      title: anchorNode.title,
      repoId: anchorNode.repoId,
      y: cursorY - 12,
      height: rowHeight,
      isSpinoffProject: Boolean(anchorNode.originAnchorId),
    });

    // Anchor Chat 0 centered vertically on the left
    const anchorOff = offsets[anchorNode.id] ?? { dx: 0, dy: 0 };
    const anchorY = cursorY + Math.round((rowHeight - ANCHOR_H) / 2);
    positioned.push({
      node: anchorNode,
      x: COL_X.anchor + anchorOff.dx,
      y: anchorY + anchorOff.dy,
      width: CARD_W + 14,
      height: ANCHOR_H,
      clusterAnchorId: anchorId,
    });

    // Col 1: Direct Orbit
    const col1YById = new Map<string, number>();
    const col1H = col1.length * CARD_H + Math.max(0, col1.length - 1) * GAP_Y;
    const col1StartY = cursorY + Math.max(6, Math.round((rowHeight - col1H) / 2));
    col1.forEach((node, idx) => {
      const y = col1StartY + idx * (CARD_H + GAP_Y);
      col1YById.set(node.id, y);
      const off = offsets[node.id] ?? { dx: 0, dy: 0 };
      positioned.push({
        node,
        x: COL_X.core + off.dx,
        y: y + off.dy,
        width: CARD_W,
        height: CARD_H,
        clusterAnchorId: anchorId,
      });
    });

    // Col 2: Diverged & Detours (aligned near parent Y to keep wires horizontal and crossing-free)
    col2.sort((a, b) => {
      const ya = (a.parentChatId ? col1YById.get(a.parentChatId) : undefined) ?? cursorY;
      const yb = (b.parentChatId ? col1YById.get(b.parentChatId) : undefined) ?? cursorY;
      return ya - yb || a.driftScore - b.driftScore;
    });
    const col2H = col2.length * CARD_H + Math.max(0, col2.length - 1) * GAP_Y;
    const col2StartY = cursorY + Math.max(6, Math.round((rowHeight - col2H) / 2));
    let prevCol2Bottom = -Infinity;
    col2.forEach((node, idx) => {
      const idealParentY = node.parentChatId ? col1YById.get(node.parentChatId) : undefined;
      const fallbackY = col2StartY + idx * (CARD_H + GAP_Y);
      const desiredY = idealParentY !== undefined ? idealParentY : fallbackY;
      const y = Math.max(desiredY, prevCol2Bottom + GAP_Y);
      prevCol2Bottom = y + CARD_H;
      const off = offsets[node.id] ?? { dx: 0, dy: 0 };
      positioned.push({
        node,
        x: COL_X.spinoff_zone + off.dx,
        y: y + off.dy,
        width: CARD_W,
        height: CARD_H,
        clusterAnchorId: anchorId,
      });
    });

    // Col 3: Quiet Margin (sorted near parent Y when possible)
    col3.sort((a, b) => {
      const ya = (a.parentChatId ? col1YById.get(a.parentChatId) : undefined) ?? cursorY;
      const yb = (b.parentChatId ? col1YById.get(b.parentChatId) : undefined) ?? cursorY;
      return ya - yb || b.yakShaveDepth - a.yakShaveDepth;
    });
    const col3H = col3.length * CARD_H + Math.max(0, col3.length - 1) * GAP_Y;
    const col3StartY = cursorY + Math.max(6, Math.round((rowHeight - col3H) / 2));
    col3.forEach((node, idx) => {
      const off = offsets[node.id] ?? { dx: 0, dy: 0 };
      positioned.push({
        node,
        x: COL_X.margin + off.dx,
        y: col3StartY + idx * (CARD_H + GAP_Y) + off.dy,
        width: CARD_W,
        height: CARD_H,
        clusterAnchorId: anchorId,
      });
    });

    cursorY += rowHeight + 52;
  }

  return {
    nodes: positioned,
    bounds: computeBounds(positioned, 1280, Math.max(520, cursorY + 28)),
    driftBands,
    clusterBands,
  };
}

/**
 * Lens 3: Chat-Native Repo Swimlanes
 */
export function layoutRepoSwimlanes(
  graph: ChatRelationGraph,
  offsets: Record<string, { dx: number; dy: number }> = {}
): ChatLayoutResult {
  const repos = Array.from(new Set(graph.nodes.map((n) => n.repoId))).sort();
  const positioned: PositionedChatNode[] = [];
  const repoLanes: RepoLaneHeader[] = [];
  let cursorY = 48;

  for (const repoId of repos) {
    const laneNodes = graph.nodes
      .filter((n) => n.repoId === repoId)
      .sort((a, b) => b.startedMinutesAgo - a.startedMinutesAgo);

    const laneHeight = CARD_H + 68;
    repoLanes.push({
      repoId,
      y: cursorY,
      height: laneHeight,
      count: laneNodes.length,
    });

    laneNodes.forEach((node, idx) => {
      const off = offsets[node.id] ?? { dx: 0, dy: 0 };
      positioned.push({
        node,
        x: 200 + idx * (CARD_W + 32) + off.dx,
        y: cursorY + 34 + off.dy,
        width: CARD_W,
        height: CARD_H,
        clusterAnchorId: node.anchorId,
      });
    });

    cursorY += laneHeight + 18;
  }

  return {
    nodes: positioned,
    bounds: computeBounds(positioned, 1120, Math.max(480, cursorY + 28)),
    repoLanes,
  };
}

/**
 * Lens 2: Truthful Swim-Track Branch & Drift Timeline
 * - Left fixed label rail (0..268px): chat title, repo swatch, role, drift %
 * - Right chronological track (284..width-32px): active lifespan bar (startedMinutesAgo -> lastActiveMinutesAgo)
 * - Every chat gets its own dedicated horizontal row (62px pitch) sorted strictly by drift tier:
 *   Anchor (0%) -> Serving (<65%) -> [Truthful 65% Spin-off/Detour Divider] -> Diverged (65%+) -> Quiet Margin.
 * - Zero overlapping cards, zero curves slicing through text, 100% truthful 65% threshold divider.
 */
export function layoutDriftLineageTimeline(
  graph: ChatRelationGraph
): DriftLineageResult {
  const maxMinutesAgo = Math.max(
    90,
    ...graph.nodes.map((n) => n.startedMinutesAgo + 15)
  );
  const width = 1080;
  const trackLeft = 288;
  const trackRight = width - 88;
  const plotW = trackRight - trackLeft;

  const toTimeX = (minsAgo: number) => {
    const frac = 1 - Math.min(1, Math.max(0, minsAgo / maxMinutesAgo));
    return Math.round(trackLeft + frac * plotW);
  };

  const anchorNodes = graph.nodes
    .filter((n) => n.role === 'anchor')
    .sort((a, b) => Number(Boolean(a.originAnchorId)) - Number(Boolean(b.originAnchorId)));
  const clusterIds =
    anchorNodes.length > 0
      ? anchorNodes.map((a) => a.id)
      : Array.from(new Set(graph.nodes.map((n) => n.anchorId)));

  const clusters: DriftLineageResult['clusters'] = [];
  const points: DriftLineagePoint[] = [];
  let topY = 44;
  const ROW_PITCH = 62;

  clusterIds.forEach((anchorId, rowIdx) => {
    const members = graph.nodes.filter((n) => n.anchorId === anchorId);
    if (members.length === 0) return;
    const anchor = members.find((m) => m.id === anchorId) ?? members[0];

    const serving = members
      .filter((m) => m.id !== anchor.id && !m.quarantined && m.driftBand !== 'margin' && m.driftScore < 65)
      .sort((a, b) => a.driftScore - b.driftScore || b.startedMinutesAgo - a.startedMinutesAgo);

    const diverged = members
      .filter((m) => m.id !== anchor.id && !m.quarantined && m.driftBand !== 'margin' && m.driftScore >= 65)
      .sort((a, b) => a.driftScore - b.driftScore || b.startedMinutesAgo - a.startedMinutesAgo);

    const margin = members
      .filter((m) => m.id !== anchor.id && (m.quarantined || m.driftBand === 'margin'))
      .sort((a, b) => b.startedMinutesAgo - a.startedMinutesAgo);

    const clusterStartY = topY;
    let cursorY = clusterStartY + 46;
    let spinoffDividerY: number | null = null;
    let marginDividerY: number | null = null;

    const pushRow = (
      node: ChatNode,
      tier: DriftLineagePoint['tier']
    ) => {
      const startX = toTimeX(node.startedMinutesAgo);
      const rawEndX = toTimeX(node.lastActiveMinutesAgo);
      const endX = Math.min(trackRight, Math.max(startX + 18, rawEndX));
      points.push({
        node,
        x: startX,
        endX,
        y: cursorY,
        tier,
        anchorRowIndex: rowIdx,
        startedMinutesAgo: node.startedMinutesAgo,
      });
      cursorY += ROW_PITCH;
    };

    pushRow(anchor, 'anchor');
    serving.forEach((n) => pushRow(n, 'serving'));

    if (diverged.length > 0) {
      spinoffDividerY = cursorY - Math.round(ROW_PITCH / 2) + 8;
      cursorY += 24;
      diverged.forEach((n) => pushRow(n, 'diverged'));
    }

    if (margin.length > 0) {
      marginDividerY = cursorY - Math.round(ROW_PITCH / 2) + 8;
      cursorY += 24;
      margin.forEach((n) => pushRow(n, 'margin'));
    }

    const clusterHeight = Math.max(108, cursorY - clusterStartY + 6);
    clusters.push({
      anchorId,
      title: anchor.title,
      repoId: anchor.repoId,
      topY: clusterStartY,
      height: clusterHeight,
      spinoffDividerY,
      marginDividerY,
    });

    topY = clusterStartY + clusterHeight + 20;
  });

  return {
    points,
    maxMinutesAgo,
    trackLeft,
    trackRight,
    clusters,
    width,
    height: Math.max(360, topY + 24),
  };
}

/**
 * Lens 4: Behavioral Focus Board
 */
export function groupChatsForFocusBoard(
  graph: ChatRelationGraph
): FocusBoardColumns {
  const anchors: ChatNode[] = [];
  const serving: ChatNode[] = [];
  const spinoffs: ChatNode[] = [];
  const margin: ChatNode[] = [];

  for (const node of graph.nodes) {
    if (node.role === 'anchor') {
      anchors.push(node);
    } else if (node.driftBand === 'margin' || node.quarantined) {
      margin.push(node);
    } else if (node.driftBand === 'spinoff_zone' || node.role === 'spinoff') {
      spinoffs.push(node);
    } else {
      serving.push(node);
    }
  }

  return {
    anchors: anchors.sort((a, b) => a.lastActiveMinutesAgo - b.lastActiveMinutesAgo),
    serving: serving.sort((a, b) => a.driftScore - b.driftScore),
    spinoffs: spinoffs.sort((a, b) => b.driftScore - a.driftScore),
    margin: margin.sort((a, b) => b.yakShaveDepth - a.yakShaveDepth),
  };
}
