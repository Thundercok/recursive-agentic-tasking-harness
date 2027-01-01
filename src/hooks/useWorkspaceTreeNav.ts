import { useCallback, useMemo, useState, type Dispatch, type MouseEvent as ReactMouseEvent, type SetStateAction } from 'react';
import { apiFetch } from '../engine/apiToken';
import { chatItems, findTreeItem, RECENT_MINUTES, treeRows, type TreeChat, type TreeItem } from '../engine/chatTree';
import { pushWikiTarget, type WikiHistoryState } from '../engine/fieldNotes';
import { planProjectRemoval, removeProjectConfirmText, removeProjectToast } from '../engine/projectRemoval';
import {
  isSettledStatus,
  patchWorkNodeInOverlay,
  type RepoAntiClutterResult,
  type WorkGraphOverlay,
  type WorkGraphWorkspaceData,
  type WorkNode,
} from '../engine/workGraph';
import type { ContextMenuState } from '../components/ContextMenu';

const FLIPPED_ROWS_KEY = 'rat_tree_flipped';
const HIDDEN_REPOS_KEY = 'rat_hidden_repos';

function readJsonLocal<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage quota/privacy errors
  }
}

export interface DeskMetaPatch {
  hiddenPlates?: string[];
  pinnedPlates?: string[];
  pinnedChats?: string[];
  titles?: Record<string, string>;
}

export interface UseWorkspaceTreeNavOptions {
  workspace: WorkGraphWorkspaceData;
  activeRepoId: string;
  inspectedNode: WorkNode | null;
  inspectedShelvedKey: string | null;
  unpickedRepoIds: ReadonlySet<string>;
  isHomeOpen: boolean;
  classifiedByRepo: ReadonlyMap<string, RepoAntiClutterResult>;
  liveAvailable: boolean;
  hiddenRepos: string[];
  setHiddenRepos: Dispatch<SetStateAction<string[]>>;
  pinnedPlates: string[];
  setPinnedPlates: Dispatch<SetStateAction<string[]>>;
  pinnedChats: string[];
  setPinnedChats: Dispatch<SetStateAction<string[]>>;
  plateTitles: Record<string, string>;
  setPlateTitles: Dispatch<SetStateAction<Record<string, string>>>;
  showHiddenRepos: boolean;
  showQuietPlates: boolean;
  persistDeskMeta: (patch: DeskMetaPatch) => void;
  commitOverlay: (
    updater: (prev: WorkGraphOverlay) => WorkGraphOverlay,
    toastMessage?: string,
    recordUndo?: boolean
  ) => void;
  setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
  setMobileRailOpen: Dispatch<SetStateAction<boolean>>;
  setPicking: Dispatch<SetStateAction<boolean>>;
  setReading: Dispatch<SetStateAction<WikiHistoryState>>;
  setInspectedNodeId: Dispatch<SetStateAction<string | null>>;
  setInspectedShelvedKey: Dispatch<SetStateAction<string | null>>;
  setSelectedIds: Dispatch<SetStateAction<string[]>>;
  setActiveRepoId: Dispatch<SetStateAction<string>>;
  handleSelectRepo: (repoId: string) => void;
  startNewChat: (repoId: string) => void;
  copyNodeMarkdown: (node: WorkNode) => void;
  exportNodeMarkdown: (node: WorkNode) => void;
  handleMarkNodeDone: (node: WorkNode) => void;
  handleShelveNode: (node: WorkNode) => void;
  handleBinNode: (node: WorkNode) => void;
  hardDeleteNode: (node: WorkNode) => void;
  /** Bin a chat and move its transcript to the Trash, with no question and no toast. */
  moveNodeToTrash: (node: WorkNode) => Promise<{ moved: boolean; reason?: string }>;
  /** A change Cmd+Z cannot undo was made: nothing older can be undone past it. */
  markUndoBarrier: () => void;
  handleRunSlashCommand: (rawCmd: string) => void | Promise<void>;
  handleSmartHandoff: (node: WorkNode) => void | Promise<void>;
  onSendToProject: (node: WorkNode) => void;
  showToast: (text: string) => void;
}

export function useWorkspaceTreeNav({
  workspace,
  activeRepoId,
  inspectedNode,
  inspectedShelvedKey,
  unpickedRepoIds,
  isHomeOpen,
  classifiedByRepo,
  liveAvailable,
  hiddenRepos,
  setHiddenRepos,
  pinnedPlates,
  setPinnedPlates,
  pinnedChats,
  setPinnedChats,
  plateTitles,
  setPlateTitles,
  showHiddenRepos,
  showQuietPlates,
  persistDeskMeta,
  commitOverlay,
  setContextMenu,
  setMobileRailOpen,
  setPicking,
  setReading,
  setInspectedNodeId,
  setInspectedShelvedKey,
  setSelectedIds,
  setActiveRepoId,
  handleSelectRepo,
  startNewChat,
  copyNodeMarkdown,
  exportNodeMarkdown,
  handleMarkNodeDone,
  handleShelveNode,
  handleBinNode,
  hardDeleteNode,
  moveNodeToTrash,
  markUndoBarrier,
  handleRunSlashCommand,
  handleSmartHandoff,
  onSendToProject,
  showToast,
}: UseWorkspaceTreeNavOptions) {
  const [flippedRows, setFlippedRows] = useState<Set<string>>(
    () => new Set(readJsonLocal<string[]>(FLIPPED_ROWS_KEY, []))
  );
  const [fullRows, setFullRows] = useState<Set<string>>(() => new Set());

  const chatTree = useMemo(() => {
    const pastKeys = new Set<string>();
    const projectItems: TreeItem[] = [];
    let quietCount = 0;

    const projectRepos = workspace.repos
      .filter((r) => r.repoId !== '_inbox' && r.repoId !== 'Github' && !unpickedRepoIds.has(r.repoId))
      .filter((r) => showHiddenRepos || !hiddenRepos.includes(r.repoId));

    const ordered = [...projectRepos].sort((a, b) => {
      const aPin = pinnedPlates.includes(a.repoId) ? 0 : 1;
      const bPin = pinnedPlates.includes(b.repoId) ? 0 : 1;
      if (aPin !== bPin) return aPin - bPin;
      const aFg = classifiedByRepo.get(a.repoId)?.foregroundNodes.length ?? 0;
      const bFg = classifiedByRepo.get(b.repoId)?.foregroundNodes.length ?? 0;
      if ((aFg > 0 ? 0 : 1) !== (bFg > 0 ? 0 : 1)) return aFg > 0 ? -1 : 1;
      return a.repoId.localeCompare(b.repoId);
    });

    for (const repo of ordered) {
      const cls = classifiedByRepo.get(repo.repoId);
      const fg = cls?.foregroundNodes ?? [];
      const recentArchived: TreeChat[] = (cls?.allShelvedItems ?? [])
        .filter((it) => it.node && it.updatedMinutesAgo <= RECENT_MINUTES)
        .map((it) => {
          pastKeys.add(it.key);
          return { node: it.node!, pastKey: it.key };
        });

      const isQuiet = fg.length === 0 && recentArchived.length === 0 && !pinnedPlates.includes(repo.repoId);
      if (isQuiet && repo.repoId !== activeRepoId) {
        quietCount += 1;
        if (!showQuietPlates && activeRepoId !== 'Github') continue;
      }

      const chats: TreeChat[] = [...fg.map((node) => ({ node })), ...recentArchived];

      projectItems.push({
        key: `repo:${repo.repoId}`,
        kind: 'project',
        repoId: repo.repoId,
        label: plateTitles[repo.repoId] || repo.repoId,
        node: repo.home,
        inside: chatItems(chats, pinnedChats),
      });
    }

    const root: TreeItem = {
      key: 'projects',
      kind: 'projects',
      repoId: 'Github',
      label: 'Projects',
      inside: [...projectItems, ...chatItems((classifiedByRepo.get('Github')?.foregroundNodes ?? []).map((node) => ({ node })), pinnedChats)],
    };
    return { root, quietCount, pastKeys };
  }, [
    activeRepoId,
    classifiedByRepo,
    hiddenRepos,
    pinnedChats,
    pinnedPlates,
    plateTitles,
    showHiddenRepos,
    showQuietPlates,
    workspace.repos,
    unpickedRepoIds,
  ]);

  const railTreeRows = useMemo(
    () => treeRows(chatTree.root, flippedRows, fullRows),
    [chatTree.root, flippedRows, fullRows]
  );

  const openRowKey = useMemo(() => {
    if (inspectedNode) return `chat:${inspectedNode.repoId}:${inspectedNode.id}`;
    if (inspectedShelvedKey) {
      return findTreeItem(chatTree.root, (item) => item.pastKey === inspectedShelvedKey)?.key ?? null;
    }
    return activeRepoId === 'Github' ? 'projects' : `repo:${activeRepoId}`;
  }, [activeRepoId, inspectedNode, inspectedShelvedKey, chatTree.root]);

  const handleOpenTreeItem = useCallback(
    (item: TreeItem) => {
      setMobileRailOpen(false);
      if (item.kind === 'projects') {
        handleSelectRepo('Github');
        return;
      }
      if (item.kind === 'project') {
        handleSelectRepo(item.repoId);
        return;
      }
      handleSelectRepo(item.repoId);
      if (item.pastKey) {
        setSelectedIds([]);
        setInspectedNodeId(null);
        setInspectedShelvedKey(item.pastKey);
        return;
      }
      if (item.node) {
        setInspectedShelvedKey(null);
        setSelectedIds([item.node.id]);
        setInspectedNodeId(item.node.id);
      }
    },
    [
      activeRepoId,
      handleSelectRepo,
      setActiveRepoId,
      setInspectedNodeId,
      setInspectedShelvedKey,
      setMobileRailOpen,
      setSelectedIds,
    ]
  );

  const handleToggleTreeRow = useCallback((item: TreeItem) => {
    setFlippedRows((prev) => {
      const next = new Set(prev);
      if (next.has(item.key)) next.delete(item.key);
      else next.add(item.key);
      writeLocal(FLIPPED_ROWS_KEY, JSON.stringify([...next]));
      return next;
    });
  }, []);

  const handleShowAllTreeRow = useCallback((item: TreeItem) => {
    setFullRows((prev) => new Set(prev).add(item.key));
  }, []);

  const toggleHideRepo = useCallback(
    (repoId: string, hide: boolean) => {
      setHiddenRepos((prev) => {
        const next = hide ? Array.from(new Set([...prev, repoId])) : prev.filter((id) => id !== repoId);
        writeLocal(HIDDEN_REPOS_KEY, JSON.stringify(next));
        persistDeskMeta({ hiddenPlates: next });
        return next;
      });
    },
    [persistDeskMeta, setHiddenRepos]
  );

  const togglePinPlate = useCallback(
    (repoId: string) => {
      setPinnedPlates((prev) => {
        const next = prev.includes(repoId) ? prev.filter((id) => id !== repoId) : [repoId, ...prev];
        persistDeskMeta({ pinnedPlates: next });
        return next;
      });
    },
    [persistDeskMeta, setPinnedPlates]
  );

  const togglePinChat = useCallback(
    (nodeId: string) => {
      setPinnedChats((prev) => {
        const next = prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [nodeId, ...prev];
        persistDeskMeta({ pinnedChats: next });
        return next;
      });
    },
    [persistDeskMeta, setPinnedChats]
  );

  const renamePlate = useCallback(
    (repoId: string, currentName: string) => {
      const nextName = window.prompt('Rename project:', currentName)?.trim();
      if (!nextName) return;
      setPlateTitles((prev) => {
        const next = { ...prev, [repoId]: nextName };
        persistDeskMeta({ titles: next });
        return next;
      });
      showToast(`Renamed to "${nextName}".`);
    },
    [persistDeskMeta, setPlateTitles, showToast]
  );

  // Its chats go to the Trash and the project leaves the list; the repo's own files are not touched
  const removeProjectFromDesk = useCallback(
    (repoId: string, displayName: string) => {
      const repo = workspace.repos.find((r) => r.repoId === repoId);
      const plan = planProjectRemoval({
        repoId,
        nodes: repo?.nodes ?? [],
        hiddenRepos,
        pinnedPlates,
        activeRepoId,
        repoIds: workspace.repos.map((r) => r.repoId),
      });
      if (!window.confirm(removeProjectConfirmText(displayName, plan.nodes.length, plan.nodes.map((n) => n.source)))) return;
      writeLocal(HIDDEN_REPOS_KEY, JSON.stringify(plan.hiddenRepos));
      setHiddenRepos(plan.hiddenRepos);
      setPinnedPlates(plan.pinnedPlates);
      persistDeskMeta({ hiddenPlates: plan.hiddenRepos, pinnedPlates: plan.pinnedPlates });
      if (plan.nextActiveRepoId) handleSelectRepo(plan.nextActiveRepoId);
      markUndoBarrier(); // Remove project is not undone by Cmd+Z, so Cmd+Z must not reach past it
      void Promise.all(plan.nodes.map((n) => moveNodeToTrash(n))).then((results) => {
        const moved = results.filter((r) => r.moved).length;
        showToast(removeProjectToast(displayName, moved, results.length - moved));
      });
    },
    [
      activeRepoId,
      handleSelectRepo,
      hiddenRepos,
      markUndoBarrier,
      moveNodeToTrash,
      persistDeskMeta,
      pinnedPlates,
      setHiddenRepos,
      setPinnedPlates,
      showToast,
      workspace.repos,
    ]
  );

  const renameNode = useCallback(
    (node: WorkNode) => {
      const nextName = window.prompt('Rename chat:', node.title)?.trim();
      if (!nextName) return;
      commitOverlay(
        (prev) => patchWorkNodeInOverlay(prev, node.id, { title: nextName }),
        `Renamed to "${nextName}".`,
        true
      );
      if (!node.source && !node.isCollapsedStack) {
        void apiFetch('/api/rat/cli-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rename', title: nextName, project: node.repoId, chatId: node.id }),
        }).catch(() => {});
      }
    },
    [commitOverlay]
  );

  const openTreeMenu = useCallback(
    (e: ReactMouseEvent, item: TreeItem) => {
      e.preventDefault();
      e.stopPropagation();
      if (item.kind === 'projects') {
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          header: 'Projects',
          items: [
            { id: 'open-universe', label: 'Open Universe', onSelect: () => handleSelectRepo('Github') },
            ...(liveAvailable
              ? [{ id: 'add-project', label: 'Add a project', onSelect: () => setPicking(true) }]
              : []),
          ],
        });
        return;
      }
      if (item.kind === 'project') {
        const isPinned = pinnedPlates.includes(item.repoId);
        const isHidden = hiddenRepos.includes(item.repoId);
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          header: item.label,
          items: [
            { id: 'open', label: 'Open project', onSelect: () => handleSelectRepo(item.repoId) },
            { id: 'new-chat', label: 'New chat', onSelect: () => startNewChat(item.repoId) },
            {
              id: 'read-notes',
              label: 'Read Field Note',
              onSelect: () => setReading((prev) => pushWikiTarget(prev, { kind: 'project', repoId: item.repoId })),
            },
            {
              id: 'pin',
              label: isPinned ? 'Unpin project' : 'Pin project',
              dividerBefore: true,
              onSelect: () => togglePinPlate(item.repoId),
            },
            { id: 'rename', label: 'Rename', onSelect: () => renamePlate(item.repoId, item.label) },
            {
              id: 'hide',
              label: isHidden ? 'Unhide' : 'Hide',
              dividerBefore: true,
              onSelect: () => toggleHideRepo(item.repoId, !isHidden),
            },
            {
              id: 'remove-project',
              label: 'Remove project from Desk…',
              danger: true,
              onSelect: () => removeProjectFromDesk(item.repoId, item.label),
            },
          ],
        });
        return;
      }
      const node = item.node;
      if (!node) return;
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        header: node.title,
        items: [
          {
            id: 'open',
            label: 'Open chat',
            onSelect: () => {
              handleOpenTreeItem(item);
            },
          },
          {
            id: 'field-note',
            label: 'Read Field Note',
            onSelect: () =>
              setReading((prev) =>
                pushWikiTarget(prev, { kind: 'project', repoId: node.repoId, label: node.title })
              ),
          },
          {
            id: 'pin',
            label: pinnedChats.includes(node.id) ? 'Unpin chat' : 'Pin chat',
            dividerBefore: true,
            onSelect: () => togglePinChat(node.id),
          },
          { id: 'rename', label: 'Rename', onSelect: () => renameNode(node) },
          { id: 'send-project', label: 'Continue in another project…', onSelect: () => onSendToProject(node) },
          { id: 'copy', label: 'Copy markdown', onSelect: () => copyNodeMarkdown(node) },
          { id: 'export', label: 'Export .md', onSelect: () => exportNodeMarkdown(node) },
          ...(!isSettledStatus(node.status)
            ? [{ id: 'done', label: 'Mark done', dividerBefore: true, onSelect: () => handleMarkNodeDone(node) }]
            : []),
          {
            id: 'shelve',
            label: 'Shelve',
            dividerBefore: isSettledStatus(node.status),
            onSelect: () => handleShelveNode(node),
          },
          { id: 'bin', label: 'Bin (soft)', onSelect: () => handleBinNode(node) },
          {
            id: 'delete',
            label: 'Move to Trash…',
            danger: true,
            dividerBefore: true,
            onSelect: () => hardDeleteNode(node),
          },
        ],
      });
    },
    [
      onSendToProject,
      copyNodeMarkdown,
      exportNodeMarkdown,
      handleBinNode,
      handleMarkNodeDone,
      handleSelectRepo,
      handleShelveNode,
      hardDeleteNode,
      hiddenRepos,
      liveAvailable,
      pinnedChats,
      pinnedPlates,
      removeProjectFromDesk,
      renameNode,
      renamePlate,
      setContextMenu,
      handleOpenTreeItem,
      setInspectedNodeId,
      setInspectedShelvedKey,
      setPicking,
      setReading,
      startNewChat,
      toggleHideRepo,
      togglePinChat,
      togglePinPlate,
    ]
  );

  const openChatMoreMenu = useCallback(
    (e: ReactMouseEvent<HTMLButtonElement>, node: WorkNode) => {
      const r = e.currentTarget.getBoundingClientRect();
      setContextMenu({
        x: r.left,
        y: r.bottom + 4,
        header: node.title,
        items: [
          { id: 'retry', label: 'Retry', onSelect: () => void handleRunSlashCommand('/retry') },
          { id: 'handoff', label: 'Handoff context', onSelect: () => void handleSmartHandoff(node) },
          ...(isHomeOpen
            ? []
            : [
                {
                  id: 'pin',
                  label: pinnedChats.includes(node.id) ? 'Unpin chat' : 'Pin chat',
                  dividerBefore: true,
                  onSelect: () => togglePinChat(node.id),
                },
                { id: 'rename', label: 'Rename', onSelect: () => renameNode(node) },
              ]),
          { id: 'send-project', label: 'Continue in another project…', onSelect: () => onSendToProject(node) },
          { id: 'copy', label: 'Copy markdown', onSelect: () => copyNodeMarkdown(node) },
          { id: 'export', label: 'Export .md', onSelect: () => exportNodeMarkdown(node) },
          ...(!isSettledStatus(node.status)
            ? [{ id: 'done', label: 'Mark done', dividerBefore: true, onSelect: () => handleMarkNodeDone(node) }]
            : []),
          ...(isHomeOpen
            ? []
            : [
                {
                  id: 'shelve',
                  label: 'Shelve',
                  dividerBefore: isSettledStatus(node.status),
                  onSelect: () => handleShelveNode(node),
                },
                { id: 'bin', label: 'Bin (soft)', onSelect: () => handleBinNode(node) },
                {
                  id: 'delete',
                  label: 'Move to Trash…',
                  danger: true,
                  dividerBefore: true,
                  onSelect: () => hardDeleteNode(node),
                },
              ]),
        ],
      });
    },
    [
      onSendToProject,
      copyNodeMarkdown,
      exportNodeMarkdown,
      handleBinNode,
      handleMarkNodeDone,
      handleRunSlashCommand,
      handleShelveNode,
      handleSmartHandoff,
      hardDeleteNode,
      isHomeOpen,
      pinnedChats,
      renameNode,
      setContextMenu,
      togglePinChat,
    ]
  );

  const handleInboxContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const name = plateTitles['_inbox'] || 'Inbox';
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        header: name,
        items: [
          { id: 'open', label: 'Open Inbox', onSelect: () => handleSelectRepo('_inbox') },
          { id: 'rename', label: 'Rename', onSelect: () => renamePlate('_inbox', name) },
          { id: 'hide', label: 'Hide', dividerBefore: true, onSelect: () => toggleHideRepo('_inbox', true) },
        ],
      });
    },
    [handleSelectRepo, plateTitles, renamePlate, setContextMenu, toggleHideRepo]
  );

  return {
    chatTree,
    railTreeRows,
    openRowKey,
    flippedRows,
    fullRows,
    handleOpenTreeItem,
    handleToggleTreeRow,
    handleShowAllTreeRow,
    toggleHideRepo,
    togglePinPlate,
    togglePinChat,
    renamePlate,
    renameNode,
    openTreeMenu,
    openChatMoreMenu,
    handleInboxContextMenu,
  };
}
