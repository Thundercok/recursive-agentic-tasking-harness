import type { WorkNode } from './workGraph';

/**
 * The chat the server should read for "the open chat": the focused node's project and id, as /rename sends them.
 * A node that is not a RAT chat (another app's session, a collapsed stack) names only its project, whose active
 * chat the server reads. With no node, the repo on screen.
 */
export function openChatFor(node: WorkNode | null | undefined, repoId: string): { project: string; chatId: string } {
  if (!node) return { project: repoId, chatId: '' };
  const isRatChat = !node.source && !node.isCollapsedStack;
  return { project: node.repoId || repoId, chatId: isRatChat ? node.id : '' };
}
