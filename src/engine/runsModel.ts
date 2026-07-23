import {
  fmtTokens,
  leafCount,
  onQuota,
  STATE_WORD,
  TREE_WORD,
  type TreeData,
  type TreeEvent,
  type TreeNode,
  type TreeSummary,
} from './treeView';
import {
  createConversation,
  type ConversationMessage,
  type MessageAttachment,
  type WorkspaceConversation,
  type WorkspaceSnapshot,
} from './workspaceStore';
import type { RatCoreLaneSelection, RatCoreRaceCandidate } from './ratCoreBridge';
import { DEFAULT_EXTERNAL_TOOLS, type ExternalToolId } from '../tools/registry';
import { checkSlashCommand, coreRunPromptProblem } from '../hooks/turnExecutionHelpers';

export const CORE_SLASH_COMMANDS = [
  '/build',
  '/plan',
  '/architect',
  '/ask',
  '/raw',
  '/race',
  '/trim',
  '/handoff',
  '/rat',
  '/p',
] as const;

export type UnifiedRunKind = 'tree' | 'chat' | 'sample';

export interface UnifiedRunItem {
  id: string;
  kind: UnifiedRunKind;
  title: string;
  /** Single canonical status key shared by sidebar and header. */
  status: string;
  /** Human-readable status word derived once from TREE_WORD / STATE_WORD. */
  statusLabel: string;
  stepsDone: number;
  stepsTotal: number;
  spendText: string;
  updatedAt: number;
  isSample: boolean;
  conversationId?: string;
  treeId?: string;
}

export interface SendTargetResult {
  workspace: WorkspaceSnapshot;
  conversationId: string;
  runId: string;
  createdNew: boolean;
}

export type SendGuardResult =
  | { kind: 'ok' }
  | { kind: 'refused'; message: string; nextTypoWarned: string | null };

export interface OpenNeedsYouQuestion {
  nodeId: string;
  question: string;
  seq: number;
}

const STATUS_SORT_PRIORITY: Record<string, number> = {
  needs_you: 0,
  failed: 1,
  running: 2,
};

export function statusSortRank(status: string): number {
  return STATUS_SORT_PRIORITY[status] ?? 3;
}

/** Single canonical status word using TREE_WORD and STATE_WORD from treeView.ts. */
export function formatStatusWord(status: string): string {
  return TREE_WORD[status] ?? STATE_WORD[status] ?? status;
}

/** Single canonical step status word (waiting, running, needs you, done, failed, skipped). */
export function formatStepStatusWord(status: string): string {
  return STATE_WORD[status] ?? 'waiting';
}

/** Derives the selected conversation id from the single selectedRunId source of truth. */
export function deriveConversationIdFromRun(selectedRunId: string | null): string | null {
  if (!selectedRunId || !selectedRunId.startsWith('chat:')) return null;
  const id = selectedRunId.slice('chat:'.length);
  return id || null;
}

/**
 * Resolves which conversation a submitted message must go to.
 * - If a chat in the active project is currently on screen, sends to that chat.
 * - If the empty screen, a task tree, the sample, or a chat from another project
 *   is showing, creates a new chat in the active project and opens it.
 */
export function resolveSendTarget(opts: {
  workspace: WorkspaceSnapshot;
  selectedRunId: string | null;
  activeProjectId: string;
}): SendTargetResult {
  const onScreenConvId = deriveConversationIdFromRun(opts.selectedRunId);
  if (onScreenConvId) {
    const existing = opts.workspace.conversations.find(
      (c) => c.id === onScreenConvId && !c.archived && c.projectId === opts.activeProjectId
    );
    if (existing) {
      return {
        workspace:
          opts.workspace.activeConversationId === existing.id
            ? opts.workspace
            : { ...opts.workspace, activeConversationId: existing.id },
        conversationId: existing.id,
        runId: `chat:${existing.id}`,
        createdNew: false,
      };
    }
  }

  const nextWorkspace = createConversation(opts.workspace, opts.activeProjectId);
  return {
    workspace: nextWorkspace,
    conversationId: nextWorkspace.activeConversationId,
    runId: `chat:${nextWorkspace.activeConversationId}`,
    createdNew: true,
  };
}

/**
 * Pure pre-send command validation.
 * Refused commands keep the input draft and avoid creating an empty chat.
 */
export function checkSendCommandGuard(opts: {
  rawInput: string;
  attachments: MessageAttachment[];
  enabledToolIds: ExternalToolId[];
  raceMode: boolean;
  pinnedLane: RatCoreLaneSelection;
  typoWarned: string | null;
}): SendGuardResult {
  const { rawInput, attachments, enabledToolIds, raceMode, pinnedLane, typoWarned } = opts;

  if (/^\/(?:history|vitals)(?:\s|$)/i.test(rawInput)) {
    return {
      kind: 'refused',
      message: 'Not available here. Use the RAT terminal.',
      nextTypoWarned: null,
    };
  }

  const toolCommands = DEFAULT_EXTERNAL_TOOLS.flatMap((t) =>
    t.slashCommands.map((c) => c.cmd.trim())
  );
  const enabledCommands = DEFAULT_EXTERNAL_TOOLS.filter((t) =>
    enabledToolIds.includes(t.id)
  ).flatMap((t) => t.slashCommands.map((c) => c.cmd.trim()));

  const slashCheck = checkSlashCommand(
    rawInput,
    [...CORE_SLASH_COMMANDS, ...enabledCommands],
    toolCommands.filter((c) => !enabledCommands.includes(c)),
    typoWarned
  );
  if (slashCheck?.kind === 'typo') {
    return {
      kind: 'refused',
      message: `Unknown command ${rawInput.split(/\s/)[0]}. Did you mean ${slashCheck.suggestion}? Press Enter again to send it as a message.`,
      nextTypoWarned: rawInput,
    };
  }
  if (slashCheck?.kind === 'disabled') {
    return {
      kind: 'refused',
      message: `${slashCheck.command} belongs to a tool that is turned off. Enable it in Settings.`,
      nextTypoWarned: null,
    };
  }
  if (/^\/race\s*$/i.test(rawInput)) {
    return {
      kind: 'refused',
      message: 'Add a prompt after /race.',
      nextTypoWarned: null,
    };
  }
  if (/^\/raw\s*$/i.test(rawInput) && attachments.length === 0) {
    return {
      kind: 'refused',
      message: 'Add a prompt after /raw.',
      nextTypoWarned: null,
    };
  }

  const coreProblem = coreRunPromptProblem({
    rawInput,
    attachments,
    raceMode,
    pinnedLane,
  });
  if (coreProblem) {
    return {
      kind: 'refused',
      message: coreProblem,
      nextTypoWarned: null,
    };
  }

  return { kind: 'ok' };
}

/**
 * Finds the latest open `needs_you` question (one with no later `answered` event for the same node).
 * Pass `nodeId` to check a specific step, or omit it for the latest open question in the tree.
 */
export function findOpenNeedsYouQuestion(
  events: TreeEvent[],
  nodeId?: string
): OpenNeedsYouQuestion | null {
  if (!events || events.length === 0) return null;
  const sorted = [...events].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const openByNode = new Map<string, OpenNeedsYouQuestion>();

  for (const e of sorted) {
    const key = e.node || 'root';
    if (e.kind === 'needs_you') {
      const question = (e.detail || e.ask || '').trim();
      if (question) {
        openByNode.set(key, { nodeId: key, question, seq: e.seq });
      }
    } else if (e.kind === 'answered') {
      openByNode.delete(key);
    }
  }

  if (nodeId) {
    return openByNode.get(nodeId) ?? null;
  }

  let latest: OpenNeedsYouQuestion | null = null;
  for (const item of openByNode.values()) {
    if (!latest || item.seq >= latest.seq) {
      latest = item;
    }
  }
  return latest;
}

/** Resolves the winning candidate for a core run (works for both single runs and /race). */
export function resolveCoreRunWinner(
  msg: ConversationMessage
): RatCoreRaceCandidate | null {
  if (!msg.coreRun) return null;
  return (
    msg.coreRun.winner ??
    msg.coreRun.candidates?.find((c) => c.is_winner) ??
    null
  );
}

/**
 * Resolves one assistant message's status key:
 * - Plain Q&A chats -> 'done'
 * - Runs that changed files (non-empty diff) without a passing check -> 'unverified' ("done, unverified")
 * - Races -> decided by the winner, so a losing candidate does not fail the run
 */
export function resolveAssistantMessageStatus(msg: ConversationMessage): string {
  if (msg.streaming) return 'running';

  const winner = resolveCoreRunWinner(msg);
  if (winner) {
    if (winner.verdict === 'rejected' || winner.exit_code !== 0) {
      return 'failed';
    }
    if (winner.verdict === 'verified') {
      return 'done';
    }
    if (winner.diff && winner.diff.trim().length > 0) {
      return 'unverified';
    }
    return 'done';
  }

  if (msg.error || msg.execution?.processStatus === 'error' || msg.coreRun?.ok === false) {
    return 'failed';
  }
  return 'done';
}

/**
 * Resolves a chat run's canonical status from its messages and whether THIS chat is running.
 */
export function resolveConversationRunStatus(
  conv: WorkspaceConversation,
  isRunningThisChat: boolean
): string {
  if (isRunningThisChat || conv.messages.some((m) => m.streaming)) {
    return 'running';
  }
  const last = conv.messages[conv.messages.length - 1];
  if (!last || last.role === 'user') return 'waiting';
  return resolveAssistantMessageStatus(last);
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
 * Graph is only shown for task trees with 2 or more steps.
 * 1-step trees and chats always render as readable text.
 */
export function shouldRenderTreeAsGraph(tree: TreeData): boolean {
  return leafCount(tree).total >= 2;
}

/**
 * Builds the single unified, sorted list of runs:
 * Sort order: needs you -> failed -> running -> done (newest first within each group).
 * Tree statuses come straight from the server (never recalculated in one place only).
 * Only `runningConversationId` is marked "running".
 */
export function buildUnifiedRuns(opts: {
  realTrees: TreeSummary[];
  conversations: WorkspaceConversation[];
  activeProjectId: string;
  runningConversationId: string | null;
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
    const isRunningThis = Boolean(
      opts.runningConversationId && conv.id === opts.runningConversationId
    );
    if (conv.messages.length === 0 && !isRunningThis) continue;

    const status = resolveConversationRunStatus(conv, isRunningThis);
    const totalTokens = conv.messages.reduce(
      (sum, m) => sum + (m.execution?.tokens ?? 0) + (resolveCoreRunWinner(m)?.tokens ?? 0),
      0
    );
    const parsedTime = Date.parse(conv.updatedAt || conv.createdAt || '');

    items.push({
      id: `chat:${conv.id}`,
      kind: 'chat',
      title: conv.title || 'Untitled run',
      status,
      statusLabel: formatStatusWord(status),
      stepsDone: 0,
      stepsTotal: 1,
      spendText: formatRunSpend({ spentTokens: totalTokens }),
      updatedAt: Number.isFinite(parsedTime) ? parsedTime : 0,
      isSample: false,
      conversationId: conv.id,
    });
  }

  if (opts.sampleTree) {
    const counts = leafCount(opts.sampleTree);
    const status = opts.sampleTree.status;
    items.push({
      id: `sample:${opts.sampleTree.id}`,
      kind: 'sample',
      title: opts.sampleTree.goal,
      status,
      statusLabel: formatStatusWord(status),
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

export type UnseenRunOutcome = 'done' | 'failed' | null;

/**
 * Formats the browser tab title using live (non-sample) runs and any unseen background completion.
 * Keeps the tab quiet when idle ("RAT"), and flags needs-you, running, or unseen done/failed states.
 */
export function formatDocumentTitle(opts: {
  runs: UnifiedRunItem[];
  unseenOutcome?: UnseenRunOutcome;
  baseTitle?: string;
}): string {
  const base = opts.baseTitle ?? 'RAT';
  const liveRuns = opts.runs.filter((r) => !r.isSample);

  const needsYouCount = liveRuns.filter((r) => r.status === 'needs_you').length;
  if (needsYouCount > 0) {
    return needsYouCount > 1 ? `Needs you (${needsYouCount}) · ${base}` : `Needs you · ${base}`;
  }

  const runningCount = liveRuns.filter((r) => r.status === 'running').length;
  if (runningCount > 0) {
    return `Running · ${base}`;
  }

  if (opts.unseenOutcome === 'failed') {
    return `Failed · ${base}`;
  }
  if (opts.unseenOutcome === 'done') {
    return `Done · ${base}`;
  }

  return base;
}
