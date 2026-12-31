/**
 * "Remove project from Desk…": the project's chats move to the Trash, the project leaves the list,
 * and the repo's own files are not touched. Pure planning; the workspace carries it out.
 */

export interface TrashableNode {
  id: string;
  title: string;
  repoId: string;
  archiveKey?: string;
  transcriptKey?: string;
  transcriptAlsoKeys?: string[];
  conversationId?: string;
  isCollapsedStack?: boolean;
  /** The app the chat was held in, when that was not RAT. */
  source?: 'claude' | 'antigravity';
}

/**
 * The key the server trashes a chat's transcript by (POST /api/rat/archive/delete).
 * A RAT chat's log is `sessions/<folder>_<hash>/<chat>.jsonl`, which only the server can name: the line hands it over
 * as `transcriptKey`. The Desk's own conversation id ("conv-…") names no file, nor does a "worknode:" key, so a chat
 * without either key has nothing to move.
 */
export function transcriptTrashKey(
  node: Pick<TrashableNode, 'archiveKey' | 'transcriptKey' | 'conversationId'>
): string | null {
  if (node.archiveKey) return node.archiveKey;
  if (node.transcriptKey) return node.transcriptKey;
  return node.conversationId?.includes(':') ? node.conversationId : null;
}

/**
 * The chat's other transcripts, which go to the Trash with it: a Claude Code chat that moved to a worktree has one in
 * each folder (the line's `transcriptAlsoKeys`).
 */
export function transcriptAlsoTrashKeys(node: Pick<TrashableNode, 'transcriptAlsoKeys'>): string[] {
  return (node.transcriptAlsoKeys ?? []).filter((k) => typeof k === 'string' && k.includes(':'));
}

const APP_TRANSCRIPT: Record<'claude' | 'antigravity', string> = {
  claude: 'the Claude Code transcript',
  antigravity: "the Antigravity conversation's folder",
};

/** Delete's question: a chat of another app says that app's own history moves to the Trash. */
export function deleteConfirmText(node: Pick<TrashableNode, 'title' | 'source'>): string {
  const what = node.source ? APP_TRANSCRIPT[node.source] : undefined;
  if (!what) return `Delete "${node.title}"?\n\nThe chat leaves the Desk and moves to the Trash.`;
  return `Delete "${node.title}"?\n\nThe chat leaves the Desk. This moves ${what} to the Trash; Unbin puts it back.`;
}

/** What Delete did: moved the transcript to the Trash, or only binned the chat (and why). */
export function deleteToast(
  node: Pick<TrashableNode, 'title' | 'source'>,
  outcome: { moved: boolean; reason?: string }
): string {
  const t = node.title;
  const app = node.source === 'claude' ? 'Claude Code' : node.source === 'antigravity' ? 'Antigravity' : '';
  if (outcome.moved) return app ? `Moved "${t}" to Trash, with its ${app} transcript.` : `Moved "${t}" to Trash.`;
  if (outcome.reason === 'no_transcript')
    return app
      ? `Binned "${t}"; its ${app} transcript was not found, so nothing moved to the Trash.`
      : `Binned "${t}"; it has no transcript yet, so nothing moved to the Trash.`;
  if (outcome.reason === 'unreachable') return `Binned "${t}"; the Trash could not be reached.`;
  return `Binned "${t}", but its transcript stays: ${outcome.reason}`;
}

export function removeProjectConfirmText(
  displayName: string,
  chatCount: number,
  apps: readonly (string | undefined)[] = []
): string {
  const chats = chatCount === 1 ? 'Its 1 chat moves' : `Its ${chatCount} chats move`;
  const names = [
    ...(apps.includes('claude') ? ['Claude Code transcripts'] : []),
    ...(apps.includes('antigravity') ? ["Antigravity conversations' folders"] : []),
  ];
  const also = names.length ? `, with the ${names.join(' and ')}` : '';
  return `Remove "${displayName}" from the Desk?\n\n${chats} to the Trash${also}. The repo's own files stay untouched.`;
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

/** What Unbin did with a transcript Delete had moved to the Trash (the server's `transcript`). */
export type UnbinTranscript = 'restored' | 'back' | 'kept' | 'gone' | 'nowhere';

export function unbinToast(title: string, transcript?: string): string {
  if (transcript === 'restored') return `Unbinned "${title}"; its transcript is back from the Trash.`;
  if (transcript === 'kept')
    return `Unbinned "${title}". Another file has taken its transcript's place, so the copy in the Trash stays there.`;
  if (transcript === 'gone') return `Unbinned "${title}", but its transcript is no longer in the Trash.`;
  if (transcript === 'nowhere')
    return `Unbinned "${title}", but the folder its transcript came from is no longer there, so it stays in the Trash.`;
  return `Unbinned "${title}".`;
}
