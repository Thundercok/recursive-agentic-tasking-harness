import {
  deriveCleanNodeTitle,
  deriveDistilledSummary,
  type RawLogEntry,
  type WorkNode,
} from './workGraph';

export interface AdjacentNodeLinks {
  parents: WorkNode[];
  children: WorkNode[];
}

export const SPLIT_CHAT_MIN_WIDTH_PX = 380;
export const SPLIT_CHAT_MAX_WIDTH_PX = 920;
export const SPLIT_CANVAS_MIN_WIDTH_PX = 280;
export const SPLIT_CHAT_WIDTH_STORAGE_KEY = 'rat.workGraph.chatWidthPx';

/**
 * Resolve direct upstream parents and downstream children for a node so the
 * focused Deep Chat header can render 1-click spatial jump pills.
 */
export function getAdjacentNodeLinks(
  nodes: readonly WorkNode[],
  nodeId: string
): AdjacentNodeLinks {
  const byId = new Map<string, WorkNode>();
  for (const n of nodes) byId.set(n.id, n);

  const current = byId.get(nodeId);
  if (!current) return { parents: [], children: [] };

  const sortOrder = (a: WorkNode, b: WorkNode) =>
    a.createdOrder - b.createdOrder || a.id.localeCompare(b.id);

  const parentSeen = new Set<string>();
  const parents: WorkNode[] = [];
  for (const pid of current.parentIds) {
    if (pid === nodeId || parentSeen.has(pid)) continue;
    const found = byId.get(pid);
    if (found) {
      parentSeen.add(pid);
      parents.push(found);
    }
  }
  parents.sort(sortOrder);

  const children = nodes
    .filter((n) => n.id !== nodeId && n.parentIds.includes(nodeId))
    .sort(sortOrder);

  return { parents, children };
}

/**
 * Zero-token local builder for forking a new child node directly from a
 * specific chat turn inside Deep Chat.
 */
export function buildForkedTurnNode(params: {
  parentNode: WorkNode;
  turn: RawLogEntry;
  newId: string;
  createdOrder: number;
}): WorkNode {
  const { parentNode, turn, newId, createdOrder } = params;
  const fallbackTitle = `Branch from ${parentNode.title}`;
  const cleanTitle = deriveCleanNodeTitle(turn.content, fallbackTitle);
  const summary =
    deriveDistilledSummary(turn.content) ||
    `Branched from "${parentNode.title}" (${turn.role === 'user' ? 'your turn' : turn.agent || parentNode.agent}).`;

  const seededTurn: RawLogEntry = {
    id: `fork-seed-${turn.id}`,
    role: turn.role,
    agent: turn.agent || parentNode.agent,
    content: turn.content,
    ...(turn.diff ? { diff: turn.diff } : {}),
  };

  return {
    id: newId,
    repoId: parentNode.repoId,
    parentIds: [parentNode.id],
    title: cleanTitle,
    summary,
    status: 'done',
    step: 'you',
    agent: turn.agent || parentNode.agent,
    files: [],
    rawLog: [seededTurn],
    ...(turn.diff ? { diff: turn.diff } : {}),
    updatedMinutesAgo: 0,
    createdOrder,
  };
}

/**
 * Clamp the user-dragged split chat pane width so both the zoomed graph canvas
 * and the chat pane stay comfortably usable across desktop viewports.
 */
export function clampSplitChatWidth(
  rawWidthPx: number,
  containerWidthPx: number,
  options?: {
    minChatPx?: number;
    maxChatPx?: number;
    minCanvasPx?: number;
  }
): number {
  const minChat = options?.minChatPx ?? SPLIT_CHAT_MIN_WIDTH_PX;
  const maxChat = options?.maxChatPx ?? SPLIT_CHAT_MAX_WIDTH_PX;
  const minCanvas = options?.minCanvasPx ?? SPLIT_CANVAS_MIN_WIDTH_PX;

  const availableForChat = Math.max(minChat, Math.floor(containerWidthPx - minCanvas));
  const upperBound = Math.max(minChat, Math.min(maxChat, availableForChat));
  return Math.round(Math.max(minChat, Math.min(upperBound, rawWidthPx)));
}

export function loadSavedSplitChatWidth(): number | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(SPLIT_CHAT_WIDTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < SPLIT_CHAT_MIN_WIDTH_PX) return null;
    return Math.round(parsed);
  } catch {
    return null;
  }
}

export function saveSplitChatWidth(widthPx: number | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (widthPx === null) {
      window.localStorage.removeItem(SPLIT_CHAT_WIDTH_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SPLIT_CHAT_WIDTH_STORAGE_KEY, String(Math.round(widthPx)));
    }
  } catch {
    // ignore storage quota / privacy mode errors
  }
}
