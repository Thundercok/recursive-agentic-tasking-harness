import { memo, useEffect, useRef, type HTMLAttributes, type MouseEvent } from 'react';
import { PanelLeftClose } from 'lucide-react';
import { type TreeItem, type TreeRow } from '../engine/chatTree';
import type { UsagePool } from '../engine/usage';
import type { ArchiveEntryRecord, WorkNode } from '../engine/workGraph';
import type { WaitingQueueItem } from '../engine/workGraphTriage';
import { formatShortcutLabel } from '../engine/keyboardShortcuts';
import { ChatTree } from './ChatTree';
import { DeskInput } from './deskUi';
import { UsageCard } from './UsageCard';

export interface WorkspaceSearchActiveHit {
  repoId: string;
  node: WorkNode;
}

export interface WorkspaceSearchArchiveHit {
  key: string;
  entryId: string;
  repoId: string;
  title: string;
  workStatus: string;
}

export interface WorkspaceBinnedItem {
  key: string;
  title: string;
  repoId: string;
  source: string;
}

export interface WorkspaceLeftRailProps {
  /** Whether the workspace is currently displaying sample data. */
  isSample: boolean;
  hasRealLiveProjects: boolean;
  onExitSamplePreview: () => void;
  onToggleSidebar: () => void;

  // Search & quick switcher
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  onOpenQuickSwitcher: () => void;
  activeSearchHits: readonly WorkspaceSearchActiveHit[];
  deepArchiveSearchHits: readonly WorkspaceSearchArchiveHit[];
  onSelectActiveSearchHit: (repoId: string, nodeId: string) => void;
  onSelectArchiveSearchHit: (repoId: string, key: string) => void;
  onRestoreArchiveSearchHit: (key: string) => void;

  // Waiting triage header
  waitingItems: readonly WaitingQueueItem[];
  inspectedNodeId: string | null;
  onOpenTriageItem: (item: WaitingQueueItem) => void;
  onUntangleGraph: () => void;

  // Inbox row
  showInboxRow: boolean;
  inboxActive: boolean;
  inboxDisplayName: string;
  inboxCount: number;
  onSelectInbox: () => void;
  onInboxContextMenu: (e: MouseEvent<HTMLButtonElement>) => void;

  // Recursive project/chat tree
  treeRows: readonly TreeRow[];
  openRowKey: string | null;
  hiddenRepos: readonly string[];
  onOpenTreeItem: (item: TreeItem) => void;
  onToggleTreeRow: (item: TreeItem) => void;
  onShowAllTreeRow: (item: TreeItem) => void;
  onNewChatInRepo?: (repoId: string) => void;
  onOpenTreeMenu: (e: MouseEvent, item: TreeItem) => void;
  hoverProps: (node: WorkNode) => HTMLAttributes<HTMLElement>;

  // Quiet / hidden / add project toggles
  quietProjectsCount: number;
  showQuietPlates: boolean;
  onToggleQuietPlates: () => void;
  hiddenProjectsCount: number;
  showHiddenRepos: boolean;
  onToggleHiddenRepos: () => void;
  liveAvailable: boolean;
  onOpenProjectPicker: () => void;

  // Archived list
  olderArchiveEntries: readonly (Pick<ArchiveEntryRecord, 'key' | 'title' | 'source'> & { repoId: string })[];
  /** The label of "Load more" while the archive has pages not read yet; null hides it. */
  archiveLoadMore?: string | null;
  archiveLoadingMore?: boolean;
  onLoadMoreArchive?: () => void;
  showArchivedChats: boolean;
  onToggleArchivedChats: () => void;
  onOpenArchivedEntry: (key: string) => void;

  // Bottom rail: quota, binned, controls, settings
  usage: readonly UsagePool[] | null;
  activePool?: string;
  onRefreshUsage?: () => void;
  binnedItems: readonly WorkspaceBinnedItem[];
  binnedDrawerOpen: boolean;
  onToggleBinnedDrawer: () => void;
  onCloseBinnedDrawer: () => void;
  onUnbinItem: (item: WorkspaceBinnedItem) => void;
  noWorkYet: boolean;
  totalTurns: number;
  onOpenControls: () => void;
  onOpenSettings: () => void;

  /** Mobile drawer overlay control */
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

const RailBody = memo(function RailBody({
  isSample,
  hasRealLiveProjects,
  onExitSamplePreview,
  onToggleSidebar,
  searchQuery,
  onSearchQueryChange,
  onOpenQuickSwitcher,
  activeSearchHits,
  deepArchiveSearchHits,
  onSelectActiveSearchHit,
  onSelectArchiveSearchHit,
  onRestoreArchiveSearchHit,
  waitingItems,
  inspectedNodeId,
  onOpenTriageItem,
  onUntangleGraph,
  showInboxRow,
  inboxActive,
  inboxDisplayName,
  inboxCount,
  onSelectInbox,
  onInboxContextMenu,
  treeRows,
  openRowKey,
  hiddenRepos,
  onOpenTreeItem,
  onToggleTreeRow,
  onShowAllTreeRow,
  onNewChatInRepo,
  onOpenTreeMenu,
  hoverProps,
  quietProjectsCount,
  showQuietPlates,
  onToggleQuietPlates,
  hiddenProjectsCount,
  showHiddenRepos,
  onToggleHiddenRepos,
  liveAvailable,
  onOpenProjectPicker,
  olderArchiveEntries,
  archiveLoadMore = null,
  archiveLoadingMore = false,
  onLoadMoreArchive,
  showArchivedChats,
  onToggleArchivedChats,
  onOpenArchivedEntry,
  usage,
  activePool,
  onRefreshUsage,
  binnedItems,
  binnedDrawerOpen,
  onToggleBinnedDrawer,
  onCloseBinnedDrawer,
  onUnbinItem,
  noWorkYet,
  totalTurns,
  onOpenControls,
  onOpenSettings,
}: Omit<WorkspaceLeftRailProps, 'mobileOpen' | 'onCloseMobile'>) {
  const isFaded = (item: TreeItem) =>
    item.kind === 'project' && hiddenRepos.includes(item.repoId);

  return (
    <aside
      aria-label="Work Graph repositories"
      className="relative flex h-full w-[220px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)] text-[var(--ink)] select-none"
    >
      <div className="flex items-center gap-1.5 px-3.5 pt-4 pb-2">
        <span className="mr-auto font-editorial text-[15.5px] font-medium tracking-[-0.01em] text-[var(--ink)]">
          Work Graph
        </span>
        {isSample &&
          (hasRealLiveProjects ? (
            <button
              type="button"
              onClick={onExitSamplePreview}
              className="text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
            >
              Sample · Live
            </button>
          ) : (
            <span className="text-[11px] text-[var(--muted)]">Sample</span>
          ))}
        <button
          type="button"
          data-testid="sidebar-collapse-btn"
          onClick={onToggleSidebar}
          title={`Hide the sidebar (${formatShortcutLabel('⌘B')})`}
          aria-label="Hide the sidebar"
          className="flex h-8 w-8 items-center justify-center rounded-[5px] text-[var(--muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
        >
          <PanelLeftClose className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Cross-repo quick search */}
      <div className="px-2.5 pb-2">
        <div className="relative flex items-center">
          <DeskInput
            type="search"
            aria-label="Search chats in every project"
            data-testid="rail-search-input"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="Search chats…"
            className="desk-input-trail pl-2.5"
          />
          <button
            type="button"
            data-testid="rail-quick-jump-btn"
            title={`Quick jump (${formatShortcutLabel('⌘K')})`}
            aria-label="Open quick jump"
            onClick={onOpenQuickSwitcher}
            className="absolute right-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[11px] leading-none text-[var(--muted)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
          >
            {formatShortcutLabel('⌘K')}
          </button>
        </div>

        {searchQuery.trim() && (
          <div
            data-testid="rail-search-results"
            className="mt-1 space-y-1 max-h-64 overflow-y-auto rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-1"
          >
            {activeSearchHits.length === 0 && deepArchiveSearchHits.length === 0 ? (
              <div className="px-2 py-1 text-[11px] text-[var(--muted)]">No matches</div>
            ) : (
              <>
                {activeSearchHits.map(({ repoId, node }) => (
                  <button
                    key={`${repoId}:${node.id}`}
                    type="button"
                    data-testid={`search-active-hit-${node.id}`}
                    onClick={() => onSelectActiveSearchHit(repoId, node.id)}
                    className="flex w-full flex-col rounded-[5px] px-2 py-1 text-left hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <span className="truncate text-[12.5px] font-medium text-[var(--ink)]">
                      {node.title}
                    </span>
                    <span className="truncate font-mono text-[11px] text-[var(--muted)]">
                      {repoId}
                    </span>
                  </button>
                ))}

                {deepArchiveSearchHits.length > 0 && (
                  <div
                    data-testid="search-deep-archive-group"
                    className={
                      activeSearchHits.length > 0
                        ? 'border-t border-[var(--border)]/70 pt-1'
                        : ''
                    }
                  >
                    <div className="px-2 py-0.5 font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                      Deep archive
                    </div>
                    {deepArchiveSearchHits.map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center gap-1 rounded-[5px] px-2 py-1 hover:bg-[var(--bg-subtle)]"
                      >
                        <button
                          type="button"
                          data-testid={`search-archive-hit-${item.entryId}`}
                          onClick={() => onSelectArchiveSearchHit(item.repoId, item.key)}
                          className="min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <div className="truncate text-[12.5px] font-medium text-[var(--ink-secondary)]">
                            {item.title}
                          </div>
                          <div className="truncate font-mono text-[11px] text-[var(--muted)]">
                            {item.repoId} · {item.workStatus}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onRestoreArchiveSearchHit(item.key)}
                          className="shrink-0 rounded-[4px] border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                        >
                          Restore
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Waiting on you count + Untangle */}
      {waitingItems.length > 0 && (
        <div className="border-b border-[var(--warning)]/30 px-2 pb-2 pt-1.5">
          <button
            type="button"
            data-testid="rail-waiting-next"
            title={waitingItems.find((w) => w.node.id === inspectedNodeId)?.node.title ?? waitingItems[0].node.title}
            onClick={() => {
              const at = waitingItems.findIndex((w) => w.node.id === inspectedNodeId);
              onOpenTriageItem(waitingItems[at >= 0 ? (at + 1) % waitingItems.length : 0]);
            }}
            className="flex w-full min-w-0 items-center gap-2 rounded-[7px] border border-[var(--warning)]/25 bg-[var(--warning)]/8 px-2.5 py-2 text-left hover:bg-[var(--warning)]/12 cursor-pointer"
          >
            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--warning)]" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-[10px] font-semibold uppercase tracking-wide text-[var(--warning)]">Needs you · {waitingItems.length} across projects</span>
              <span className="block truncate text-[12px] font-medium text-[var(--ink)]">
                {waitingItems.find((w) => w.node.id === inspectedNodeId)?.node.title ?? waitingItems[0].node.title}
              </span>
            </span>
            <span className="shrink-0 text-[var(--warning)]" aria-hidden="true">›</span>
          </button>
          {waitingItems.length > 1 && (
            <button
              type="button"
              data-testid="rail-triage-btn"
              title="Ask the agent to help prioritize these questions (Alt+N)"
              onClick={onUntangleGraph}
              className="mt-1 w-full px-1 text-left text-[10.5px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              Need help prioritizing? Untangle the queue
            </button>
          )}
        </div>
      )}

      {/* Recursive Tree: Inbox + Projects & Chats */}
      <nav aria-label="Workspace tree" className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-2 space-y-0.5">
        {showInboxRow && (
          <button
            type="button"
            data-testid="rail-repo-_inbox"
            onClick={onSelectInbox}
            onContextMenu={onInboxContextMenu}
            className={`flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] transition-colors cursor-pointer ${
              inboxActive
                ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)]'
            }`}
          >
            <span className="truncate">{inboxDisplayName}</span>
            {inboxCount > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-[var(--muted)]">{inboxCount}</span>
            )}
          </button>
        )}

        <div className="pt-1">
          <ChatTree
            rows={treeRows}
            openKey={openRowKey}
            faded={isFaded}
            onOpen={onOpenTreeItem}
            onToggle={onToggleTreeRow}
            onShowAll={onShowAllTreeRow}
            onNewChat={onNewChatInRepo ? (item) => onNewChatInRepo(item.repoId) : undefined}
            onMenu={onOpenTreeMenu}
            hoverProps={hoverProps}
          />

          <div className="pl-3">
            {quietProjectsCount > 0 && (
              <button
                type="button"
                onClick={onToggleQuietPlates}
                className="flex w-full items-center gap-1.5 rounded-[5px] px-2 py-1 text-left text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <span>{showQuietPlates ? '▾' : '▸'}</span>
                <span>{showQuietPlates ? 'Hide quiet projects' : `Quiet projects (${quietProjectsCount})`}</span>
              </button>
            )}
            {hiddenProjectsCount > 0 && (
              <button
                type="button"
                onClick={onToggleHiddenRepos}
                className="flex w-full items-center gap-1.5 rounded-[5px] px-2 py-1 text-left text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <span>{showHiddenRepos ? 'Hide hidden' : `Hidden (${hiddenProjectsCount})`}</span>
              </button>
            )}
            {liveAvailable && (
              <button
                type="button"
                data-testid="add-project-open"
                onClick={onOpenProjectPicker}
                className="flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] text-[var(--muted)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)] cursor-pointer"
              >
                <span aria-hidden="true">+</span> Add a project
              </button>
            )}
          </div>

          {(olderArchiveEntries.length > 0 || archiveLoadMore) && (
            <div className="mt-2 border-t border-[var(--border)]/60 pt-1.5">
              <button
                type="button"
                data-testid="rail-archived-toggle"
                aria-expanded={showArchivedChats}
                onClick={onToggleArchivedChats}
                className="flex w-full items-center justify-between rounded-[6px] px-2 py-1 text-left text-[11px] font-medium text-[var(--muted)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)] cursor-pointer"
              >
                <span>
                  {showArchivedChats ? '▾' : '▸'} Archived ({olderArchiveEntries.length})
                </span>
              </button>
              {showArchivedChats && (
                <div className="ml-2 mt-0.5 max-h-48 space-y-0.5 overflow-y-auto border-l border-[var(--border)] pl-2">
                  {olderArchiveEntries.map((entry) => (
                    <button
                      key={entry.key}
                      type="button"
                      title={`${entry.repoId} · ${entry.source} · ${entry.title}`}
                      onClick={() => onOpenArchivedEntry(entry.key)}
                      className="flex w-full items-center justify-between gap-1.5 rounded-[5px] px-1.5 py-1 text-left text-[12.5px] text-[var(--muted)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span className="min-w-0 flex-1"><span className="block truncate">{entry.title || entry.key}</span><span className="block truncate text-[10px]">{entry.repoId}</span></span>
                      <span className="shrink-0 font-mono text-[11px] uppercase text-[var(--muted)]">
                        {entry.key.includes('antigravity:')
                          ? 'agy'
                          : entry.key.includes('claude:')
                            ? 'cl'
                            : 'rat'}
                      </span>
                    </button>
                  ))}
                  {archiveLoadMore && onLoadMoreArchive && (
                    <button
                      type="button"
                      data-testid="rail-archive-load-more"
                      disabled={archiveLoadingMore}
                      onClick={onLoadMoreArchive}
                      className="w-full rounded-[5px] px-1.5 py-1 text-left text-[12px] font-medium text-[var(--muted)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)] cursor-pointer disabled:cursor-wait disabled:opacity-60"
                    >
                      {archiveLoadingMore ? 'Loading…' : archiveLoadMore}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </nav>

      {/* Bottom of Rail: Quota + Binned + Controls (merged Harness stats) + Settings */}
      <div className="relative shrink-0 max-h-[40%] overflow-y-auto border-t border-[var(--border)] px-2 py-2 space-y-1 text-[12.5px]">
        <UsageCard pools={usage} activePool={activePool} onRefresh={onRefreshUsage} />

        {binnedItems.length > 0 && (
          <div className="relative">
            <button
              type="button"
              data-testid="rail-binned-toggle"
              aria-expanded={binnedDrawerOpen}
              onClick={onToggleBinnedDrawer}
              className="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-left text-[var(--muted)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)] cursor-pointer"
            >
              <span>Binned</span>
              <span className="font-mono text-[11px] tabular-nums">({binnedItems.length})</span>
            </button>
            {binnedDrawerOpen && (
              <div
                role="dialog"
                aria-label="Binned items recovery"
                data-testid="rail-binned-popover"
                className="relative z-40 w-full rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[12.5px] text-[var(--ink)] shadow-[0_6px_20px_rgba(20,20,19,0.12)]"
              >
                <div className="mb-1.5 flex items-center justify-between border-b border-[var(--border)]/70 pb-1">
                  <span className="font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                    Binned ({binnedItems.length})
                  </span>
                  <button
                    type="button"
                    aria-label="Close binned list"
                    onClick={onCloseBinnedDrawer}
                    className="px-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    ×
                  </button>
                </div>
                <div className="max-h-52 space-y-1 overflow-y-auto">
                  {binnedItems.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-2 rounded-[6px] border border-[var(--border)]/70 bg-[var(--bg-subtle)]/50 px-2 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium text-[var(--ink-secondary)]">
                          {item.title}
                        </div>
                        <div className="truncate font-mono text-[11px] text-[var(--muted)]">
                          {item.repoId} · {item.source}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`unbin-btn-${item.key}`}
                        onClick={() => onUnbinItem(item)}
                        className="shrink-0 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                      >
                        Unbin
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          data-testid="harness-stats-toggle"
          onClick={() => {
            onCloseBinnedDrawer();
            onOpenControls();
          }}
          className="flex w-full items-center justify-between rounded-[6px] px-2 py-1.5 text-left text-[var(--muted)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)] cursor-pointer"
        >
          <span>Controls &amp; stats</span>
          {!noWorkYet && (
            <span className="font-mono text-[11px] tabular-nums">{totalTurns} turns</span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center rounded-[6px] px-2 py-1.5 text-left text-[var(--muted)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)] cursor-pointer"
        >
          Settings
        </button>
      </div>
    </aside>
  );
});

export const WorkspaceLeftRail = memo(function WorkspaceLeftRail({
  mobileOpen = false,
  onCloseMobile,
  ...rest
}: WorkspaceLeftRailProps) {
  const drawerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mobileOpen) drawerRef.current?.querySelector<HTMLElement>('button')?.focus({preventScroll: true});
  }, [mobileOpen]);
  if (mobileOpen) {
    return (
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="Repositories navigation"
        className="absolute inset-0 z-50 flex bg-black/35 md:hidden"
        onClick={(e) => {
          if (e.target === e.currentTarget) onCloseMobile?.();
        }}
      >
        <div className="h-full">
          <RailBody {...rest} onToggleSidebar={() => onCloseMobile?.()} />
        </div>
        <button
          type="button"
          data-testid="sidebar-mobile-close-btn"
          aria-label="Close sidebar"
          onClick={() => onCloseMobile?.()}
          className="absolute right-3 top-3 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink)]"
        >
          Close
        </button>
      </div>
    );
  }

  return (
    <div className="hidden h-full md:flex">
      <RailBody {...rest} />
    </div>
  );
});
