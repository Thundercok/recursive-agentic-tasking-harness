/**
 * "Remove project from Desk…": the project's chats move to the Trash, the project leaves the list,
 * and the repo's own files are not touched. Pure planning; the workspace carries it out.
 */

export interface TrashableNode {
  id: string;
  title: string;
  repoId: string;
  archiveKey?: string;
  conversationId?: string;
  isCollapsedStack?: boolean;
}

/**
 * The key the server trashes a chat's transcript by (POST /api/rat/archive/delete).
 * A "worknode:" key names no transcript and is refused, so a chat without one has nothing to move.
 */
export function transcriptTrashKey(node: Pick<TrashableNode, 'archiveKey' | 'conversationId'>): string | null {
  if (node.archiveKey) return node.archiveKey;
  if (!node.conversationId) return null;
  return node.conversationId.includes(':') ? node.conversationId : `rat_state:${node.conversationId}`;
}

export function removeProjectConfirmText(displayName: string, chatCount: number): string {
  const chats = chatCount === 1 ? 'Its 1 chat moves' : `Its ${chatCount} chats move`;
  return `Remove "${displayName}" from the Desk?\n\n${chats} to the Trash. The repo's own files stay untouched.`;
}

export interface ProjectRemovalPlan<N extends TrashableNode> {
  /** Chats to bin and move to the Trash (a collapsed stack is a stand-in, not a chat). */
  nodes: N[];
  hiddenRepos: string[];
  pinnedPlates: string[];
  /** The project to show instead when the removed one was open; null leaves the view as it is. */
  nextActiveRepoId: string | null;
}

export function planProjectRemoval<N extends TrashableNode>(params: {
  repoId: string;
  nodes: readonly N[];
  hiddenRepos: readonly string[];
  pinnedPlates: readonly string[];
  activeRepoId: string;
  repoIds: readonly string[];
}): ProjectRemovalPlan<N> {
  const { repoId, hiddenRepos, pinnedPlates, activeRepoId, repoIds } = params;
  const hidden = Array.from(new Set([...hiddenRepos, repoId]));
  let nextActiveRepoId: string | null = null;
  if (activeRepoId === repoId) {
    nextActiveRepoId =
      repoIds.find((id) => id !== repoId && id !== '_inbox' && id !== 'Github' && !hidden.includes(id)) ?? 'Github';
  }
  return {
    nodes: params.nodes.filter((n) => !n.isCollapsedStack),
    hiddenRepos: hidden,
    pinnedPlates: pinnedPlates.filter((id) => id !== repoId),
    nextActiveRepoId,
  };
}

export function removeProjectToast(displayName: string, moved: number, binnedOnly: number): string {
  const parts = [`Removed "${displayName}" from the Desk`];
  if (moved > 0) parts.push(`${moved === 1 ? '1 chat' : `${moved} chats`} moved to the Trash`);
  if (binnedOnly > 0) parts.push(`${binnedOnly === 1 ? '1 chat' : `${binnedOnly} chats`} binned, transcript not moved`);
  return `${parts.join('; ')}.`;
}
