import type { WorkGraphOverlay, WorkNode } from './workGraph';

export type ProjectsDockScope = 'projects' | 'loose';
export type ProjectsAccessMode = 'readonly' | 'edit';

const MULTI_REPO_MUTATION_RE =
  /\b(sync|update|edit|modify|write|apply|fix|refactor|bump|patch|commit|push|rename|delete|remove|migrate|upgrade|rewrite|enforce|format)\b/i;

/**
 * Determines whether a portfolio-level prompt run from `Projects` requires explicit
 * user confirmation before touching multiple repositories.
 *
 * - Loose chats (`scope === 'loose'`) never touch multiple repos -> returns `false`.
 * - Portfolio chats in explicit `'edit'` mode ALWAYS require confirmation -> returns `true`.
 * - Portfolio chats in `'readonly'` mode remain safe by default, UNLESS the prompt text
 *   explicitly asks to modify/sync/write across repositories, in which case we surface
 *   the confirmation guard so the user can choose "Confirm multi-repo edit" vs "Keep read-only".
 */
export function requiresMultiRepoConfirmation(
  scope: ProjectsDockScope,
  accessMode: ProjectsAccessMode,
  promptText: string
): { required: boolean; reason: 'explicit-edit' | 'mutating-intent' | null } {
  if (scope !== 'projects') {
    return { required: false, reason: null };
  }
  if (accessMode === 'edit') {
    return { required: true, reason: 'explicit-edit' };
  }
  const trimmed = promptText.trim();
  if (trimmed.length > 0 && MULTI_REPO_MUTATION_RE.test(trimmed)) {
    return { required: true, reason: 'mutating-intent' };
  }
  return { required: false, reason: null };
}

/**
 * Moves a loose/unplaced chat (`_inbox`) into a target project repo — or returns a
 * project chat to `_inbox` ("keep loose") — inside `WorkGraphOverlay` without losing
 * conversation turns, diff, or touched files.
 */
export function moveNodeToRepoInOverlay(
  overlay: WorkGraphOverlay,
  node: WorkNode,
  targetRepoId: string
): { overlay: WorkGraphOverlay; movedNode: WorkNode } {
  const cleanTarget = targetRepoId.trim();
  if (!cleanTarget || cleanTarget === node.repoId) {
    return { overlay, movedNode: node };
  }

  const alreadyAdded = overlay.addedNodes.some((n) => n.id === node.id);
  if (alreadyAdded) {
    const movedNode: WorkNode = {
      ...node,
      repoId: cleanTarget,
      parentIds: [],
      updatedMinutesAgo: 0,
    };
    return {
      movedNode,
      overlay: {
        ...overlay,
        addedNodes: overlay.addedNodes.map((n) => (n.id === node.id ? movedNode : n)),
      },
    };
  }

  const movedId = `moved-${cleanTarget}-${node.id}`;
  const movedNode: WorkNode = {
    ...node,
    id: movedId,
    repoId: cleanTarget,
    parentIds: [],
    updatedMinutesAgo: 0,
  };
  const removed = new Set(overlay.removedNodeIds ?? []);
  removed.add(node.id);

  return {
    movedNode,
    overlay: {
      ...overlay,
      removedNodeIds: [...removed],
      addedNodes: [...overlay.addedNodes.filter((n) => n.id !== movedId), movedNode],
    },
  };
}

/**
 * Creates a first-class local `WorkNode` for either a portfolio meta-chat (`repoId: 'Github'`)
 * or a free-floating unplaced chat (`repoId: '_inbox'`) launched from the `Projects` dock.
 */
export function buildProjectsOrLooseNode(params: {
  id: string;
  scope: ProjectsDockScope;
  accessMode: ProjectsAccessMode;
  prompt: string;
  agent: WorkNode['agent'];
  repoLabels?: readonly string[];
}): WorkNode {
  const cleanPrompt = params.prompt.trim();
  const titleBase = cleanPrompt.split('\n')[0]?.trim() || (params.scope === 'loose' ? 'Loose thought' : 'Portfolio audit');
  const title = titleBase.length > 54 ? `${titleBase.slice(0, 51)}…` : titleBase;
  const isProjects = params.scope === 'projects';
  const reposList = (params.repoLabels ?? []).filter(Boolean);
  const accessLabel = params.accessMode === 'edit' ? 'multi-repo edit (confirmed)' : 'read-only scan';

  const replyText = isProjects
    ? params.accessMode === 'edit'
      ? `Confirmed multi-repo scope across ${reposList.length || 'all'} repositories (${reposList.slice(0, 4).join(', ')}${reposList.length > 4 ? ` +${reposList.length - 4}` : ''}). Ready to coordinate changes with isolated worktrees.`
      : `Read-only portfolio scan across ${reposList.length || 'all'} repositories (${reposList.slice(0, 4).join(', ')}${reposList.length > 4 ? ` +${reposList.length - 4}` : ''}). No repository files will be modified unless you explicitly approve a multi-repo edit.`
    : 'Started as a loose, unplaced chat — no repository required. Keep it floating here or assign it to a project anytime from the inspector.';

  return {
    id: params.id,
    repoId: isProjects ? 'Github' : '_inbox',
    title,
    parentIds: [],
    status: 'done',
    step: 'check',
    loopPath: ['do', 'check'],
    agent: params.agent,
    updatedMinutesAgo: 0,
    createdOrder: Date.now(),
    summary: isProjects
      ? `${accessLabel} · ${cleanPrompt.slice(0, 120)}`
      : `Unplaced · ${cleanPrompt.slice(0, 120)}`,
    files: [],
    rawLog: [
      {
        id: `${params.id}-u1`,
        role: 'user',
        content: cleanPrompt,
      },
      {
        id: `${params.id}-a1`,
        role: 'assistant',
        agent: params.agent,
        content: replyText,
      },
    ],
  };
}
