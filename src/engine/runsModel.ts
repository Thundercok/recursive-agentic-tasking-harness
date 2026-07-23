import {
  fmtTokens,
  leafCount,
  onQuota,
  STATE_WORD,
  TREE_WORD,
  type TreeData,
  type TreeNode,
  type TreeSummary,
} from './treeView';
import type { WorkspaceConversation } from './workspaceStore';

export type UnifiedRunKind = 'tree' | 'chat' | 'sample';

export interface UnifiedRunItem {
  id: string;
  kind: UnifiedRunKind;
  title: string;
  /** Single canonical status key shared by sidebar, header, and detail views. */
  status: string;
  /** Human-readable status word derived once from STATE_WORD / TREE_WORD. */
  statusLabel: string;
  stepsDone: number;
  stepsTotal: number;
  spendText: string;
  updatedAt: number;
  isSample: boolean;
  conversationId?: string;
  treeId?: string;
}

const STATUS_SORT_PRIORITY: Record<string, number> = {
  needs_you: 0,
  failed: 1,
  running: 2,
};

export function statusSortRank(status: string): number {
  return STATUS_SORT_PRIORITY[status] ?? 3;
}

/** Single canonical status word using STATE_WORD and TREE_WORD from treeView.ts. */
export function formatStatusWord(status: string): string {
  return TREE_WORD[status] ?? STATE_WORD[status] ?? status;
}

/** Single canonical step status word (waiting, running, needs you, done, failed, skipped). */
export function formatStepStatusWord(status: string): string {
  return STATE_WORD[status] ?? 'waiting';
}

/**
 * Resolves a tree run's canonical status once.
 * A run that finished without any check command is marked 'unverified' ("done, unverified").
 */
export function resolveTreeRunStatus(tree: Pick<TreeData, 'status' | 'root_check' | 'nodes'>): string {
  if (tree.status === 'done') {
    const hasCheck =
      Boolean(tree.root_check?.trim()) ||
      tree.nodes.some((n) => !n.group && Boolean(n.check?.trim()));
    if (!hasCheck) return 'unverified';
  }
  return tree.status;
}

/**
 * Resolves a chat/single-step run's canonical status once from its messages and active task state.
 */
export function resolveConversationRunStatus(
  conv: WorkspaceConversation,
  isRunningTask: boolean
): string {
  if (isRunningTask || conv.messages.some((m) => m.streaming)) {
    return 'running';
  }
  const last = conv.messages[conv.messages.length - 1];
  if (!last) return 'waiting';
  if (last.role === 'user') return 'waiting';
  const winner = last.coreRun?.winner;
  if (
    last.error ||
    winner?.verdict === 'rejected' ||
    (typeof winner?.exit_code === 'number' && winner.exit_code !== 0)
  ) {
    return 'failed';
  }
  if (winner?.verdict === 'verified') {
    return 'done';
  }
  return 'unverified';
}

/**
 * Formats check result for one graph step.
 * Finished without a check is always "done, unverified", never shown as a success.
 */
export function formatStepCheckResult(node: TreeNode, rootCheck?: string): string {
  const checkCmd = node.id === 'root' ? rootCheck : node.check;
  const hasCheck = Boolean(checkCmd?.trim());
  if (node.status === 'done') {
    return hasCheck ? 'check passed' : 'done, unverified';
  }
  if (node.status === 'failed') {
    return hasCheck ? 'check failed' : 'failed';
  }
  if (node.status === 'needs_you') {
    return 'needs you';
  }
  if (node.status === 'skipped') {
    return 'skipped';
  }
  return '';
}

/**
 * Quota models show tokens. Pay-per-token models show dollars.
 * Never returns "$0.00".
 */
export function formatRunSpend(opts: {
  spentUsd?: number;
  spentTokens?: number;
  allQuota?: boolean;
}): string {
  const usd = opts.spentUsd ?? 0;
  const tokens = opts.spentTokens ?? 0;
  if (opts.allQuota) {
    return tokens > 0 ? `${fmtTokens(tokens)} tokens` : '';
  }
  if (usd > 0) {
    return `$${usd.toFixed(2)}`;
  }
  if (tokens > 0) {
    return `${fmtTokens(tokens)} tokens`;
  }
  return '';
}

/** Computes spend string directly from a full TreeData. */
export function formatTreeDataSpend(tree: TreeData): string {
  const calledNodes = [tree.root, ...tree.nodes].filter((n) => n.calls);
  const allQuota = calledNodes.length > 0 && calledNodes.every(onQuota);
  const tokens =
    tree.budget.spent_tokens ||
    [tree.root, ...tree.nodes].reduce((sum, n) => sum + (n.tokens ?? 0), 0);
  const usd =
    tree.budget.spent_usd ||
    [tree.root, ...tree.nodes].reduce((sum, n) => sum + (n.cost_usd ?? 0), 0);
  return formatRunSpend({ spentUsd: usd, spentTokens: tokens, allQuota });
}

/** Never returns "0/0" or single-step counts; only formats when 2+ steps exist. */
export function formatStepsSummary(done: number, total: number): string {
  if (total < 2) return '';
  return `${done}/${total} steps`;
}

/**
 * Graph is only shown for runs with 2 or more steps.
 * 1-step runs and plain chats render as readable text.
 */
export function shouldRenderTreeAsGraph(tree: TreeData): boolean {
  return leafCount(tree).total >= 2;
}

export function conversationHasMultiStepGraph(conv: WorkspaceConversation): boolean {
  return conv.messages.some(
    (m) => Array.isArray(m.coreRun?.candidates) && m.coreRun.candidates.length >= 2
  );
}

/**
 * Builds the single unified, sorted list of runs:
 * Sort order: needs you -> failed -> running -> done (newest first within each group).
 */
export function buildUnifiedRuns(opts: {
  realTrees: TreeSummary[];
  conversations: WorkspaceConversation[];
  activeProjectId: string;
  activeConversationId: string;
  hasActiveTask: boolean;
  sampleTree: TreeData | null;
}): UnifiedRunItem[] {
  const items: UnifiedRunItem[] = [];

  for (const t of opts.realTrees) {
    items.push({
      id: `tree:${t.id}`,
      kind: 'tree',
      title: t.goal || 'Untitled run',
      status: t.status,
      statusLabel: formatStatusWord(t.status),
      stepsDone: t.done,
      stepsTotal: t.leaves,
      spendText: formatRunSpend({ spentUsd: t.spent_usd, spentTokens: t.spent_tokens }),
      updatedAt: (t.updated ?? 0) * 1000,
      isSample: false,
      treeId: t.id,
    });
  }

  for (const conv of opts.conversations) {
    if (conv.archived || conv.projectId !== opts.activeProjectId) continue;
    const isRunningThis = opts.hasActiveTask && conv.id === opts.activeConversationId;
    if (conv.messages.length === 0 && !isRunningThis) continue;

    const status = resolveConversationRunStatus(conv, isRunningThis);
    const totalTokens = conv.messages.reduce(
      (sum, m) => sum + (m.execution?.tokens ?? 0) + (m.coreRun?.winner?.tokens ?? 0),
      0
    );
    const parsedTime = Date.parse(conv.updatedAt || conv.createdAt || '');
    const raceCandidates = [...conv.messages]
      .reverse()
      .find((m) => (m.coreRun?.candidates?.length ?? 0) >= 2)?.coreRun?.candidates;
    const stepsTotal = raceCandidates ? raceCandidates.length : 1;
    const stepsDone = raceCandidates
      ? raceCandidates.filter((c) => c.exit_code === 0 && c.verdict !== 'rejected').length
      : status === 'done'
        ? 1
        : 0;

    items.push({
      id: `chat:${conv.id}`,
      kind: 'chat',
      title: conv.title || 'Untitled run',
      status,
      statusLabel: formatStatusWord(status),
      stepsDone,
      stepsTotal,
      spendText: formatRunSpend({ spentTokens: totalTokens }),
      updatedAt: Number.isFinite(parsedTime) ? parsedTime : 0,
      isSample: false,
      conversationId: conv.id,
    });
  }

  if (opts.sampleTree) {
    const counts = leafCount(opts.sampleTree);
    const resolvedStatus = resolveTreeRunStatus(opts.sampleTree);
    items.push({
      id: `sample:${opts.sampleTree.id}`,
      kind: 'sample',
      title: opts.sampleTree.goal,
      status: resolvedStatus,
      statusLabel: formatStatusWord(resolvedStatus),
      stepsDone: counts.done,
      stepsTotal: counts.total,
      spendText: formatTreeDataSpend(opts.sampleTree),
      updatedAt: (opts.sampleTree.updated ?? 0) * 1000,
      isSample: true,
      treeId: opts.sampleTree.id,
    });
  }

  items.sort((a, b) => {
    const rankDiff = statusSortRank(a.status) - statusSortRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    return b.updatedAt - a.updatedAt;
  });

  return items;
}
