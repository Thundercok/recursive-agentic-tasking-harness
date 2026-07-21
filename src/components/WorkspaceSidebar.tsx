import { useRef, useState } from 'react';
import {
  Activity,
  Archive,
  ArchiveRestore,
  BookOpen,
  Check,
  ChevronDown,
  Download,
  FolderPlus,
  Languages,
  PanelLeftClose,
  Pencil,
  Plus,
  Puzzle,
  Search,
  SlidersHorizontal,
  StickyNote,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  WorkspaceConversation,
  WorkspaceProject,
} from '../engine/workspaceStore';
import type { RunLogEntryItem } from '../engine/ratCoreBridge';
import type { WorkspaceSyncState } from '../engine/workspaceSync';
import type { ExternalToolId, ExternalToolManifest } from '../tools/registry';
import { HardwareLed } from './HardwareOrnaments';
import { foldedIncludes } from '../engine/hybridSearch';
import { formatShortcutLabel, onApplePlatform } from '../engine/keyboardShortcuts';
const keyLabel = (s: string) => formatShortcutLabel(s, onApplePlatform());

interface WorkspaceSidebarProps {
  open: boolean;
  onCollapse: () => void;
  projects: WorkspaceProject[];
  activeProject: WorkspaceProject;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (name: string) => void;
  conversations: WorkspaceConversation[];
  activeConversationId: string;
  onSelectConversation: (conversationId: string) => void;
  onCreateConversation: () => void;
  onRenameConversation: (conversationId: string, title: string) => void;
  onArchiveConversation: (conversationId: string, archived: boolean) => void;
  onDeleteConversation: (conversationId: string) => void;
  recentRuns: RunLogEntryItem[];
  onInspectRun: (taskId: string) => void;
  enabledTools: ExternalToolManifest[];
  activeToolId: ExternalToolId | 'manage' | null;
  onOpenTool: (toolId: ExternalToolId) => void;
  onManageTools: () => void;
  docCount: number;
  noteCount: number;
  syncState: WorkspaceSyncState;
  onExportWorkspace: () => void;
  onImportWorkspace: (file: File) => void;
}

function SidebarToolIcon({ id }: { id: ExternalToolId }) {
  if (id === 'documents') return <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />;
  if (id === 'notes') return <StickyNote className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />;
  if (id === 'translate') return <Languages className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />;
  return <Puzzle className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />;
}

export function WorkspaceSidebar({
  open,
  onCollapse,
  projects,
  activeProject,
  onSelectProject,
  onCreateProject,
  conversations,
  activeConversationId,
  onSelectConversation,
  onCreateConversation,
  onRenameConversation,
  onArchiveConversation,
  onDeleteConversation,
  recentRuns,
  onInspectRun,
  enabledTools,
  activeToolId,
  onOpenTool,
  onManageTools,
  docCount,
  noteCount,
  syncState,
  onExportWorkspace,
  onImportWorkspace,
}: WorkspaceSidebarProps) {
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // Import replaces every thread and note; it ran the moment a file was picked.
  const [pendingImport, setPendingImport] = useState<File | null>(null);
  const cancelRenameRef = useRef(false);

  if (!open) return null;

  const projectConversations = conversations.filter((c) => c.projectId === activeProject.id);
  const archivedCount = projectConversations.filter((c) => c.archived).length;
  const visibleConversations = projectConversations.filter((c) => {
    if (c.archived !== showArchived) return false;
    return foldedIncludes(c.title, search);
  });

  function handleCreateProjectSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = newProjectName.trim();
    if (!cleaned) return;
    onCreateProject(cleaned);
    setNewProjectName('');
    setCreatingProject(false);
  }

  function handleCommitRename(convId: string) {
    // Esc cancels: the input's blur on unmount must not save the half-typed title.
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      return;
    }
    if (editingTitle.trim()) {
      onRenameConversation(convId, editingTitle);
    }
    setEditingId(null);
    setEditingTitle('');
  }

  const topRuns = recentRuns.slice(0, 4);

  return (
    <aside
      data-testid="workspace-sidebar"
      aria-label="Workspace navigation"
      className="owca-sidebar-rack flex h-full w-[258px] shrink-0 flex-col text-[13px] select-none"
    >
      <div className="owca-brushed-bar flex h-12 shrink-0 items-center justify-between gap-2 px-3.5">
        <span className="font-display text-[13px] font-bold tracking-[-0.01em] text-[#faf8f0]">
          Workspace
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="sidebar-new-chat"
            onClick={onCreateConversation}
            title="New thread"
            className="rat-hand-btn rat-hand-btn-primary h-7 px-2.5 text-[12px]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New</span>
          </button>
          <button
            type="button"
            data-testid="sidebar-collapse-btn"
            onClick={onCollapse}
            aria-label="Collapse sidebar"
            title={keyLabel('Collapse sidebar (⌘B)')}
            className="rat-sticker-btn h-7 w-7 p-0"
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Project Switcher Bay */}
      <div className="owca-seam-b shrink-0 px-3.5 py-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="rat-engraved-text text-[11px] font-bold uppercase tracking-[0.06em] text-[var(--muted)]">
            Project
          </span>
          <button
            type="button"
            data-testid="new-project-toggle"
            onClick={() => setCreatingProject((v) => !v)}
            className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--accent)] hover:underline cursor-pointer whitespace-nowrap"
          >
            <FolderPlus className="h-3 w-3" />
            <span>New</span>
          </button>
        </div>

        <div className="relative">
          <select
            aria-label="Active project"
            data-testid="project-select"
            value={activeProject.id}
            onChange={(e) => onSelectProject(e.target.value)}
            className="owca-recessed-slot w-full appearance-none py-1.5 pl-2.5 pr-7 text-[12.5px] font-semibold text-[var(--ink)] outline-none focus:border-[var(--accent)] cursor-pointer"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]"
            aria-hidden="true"
          />
        </div>

        {creatingProject && (
          <form onSubmit={handleCreateProjectSubmit} className="mt-2 flex items-center gap-1.5">
            <input
              type="text"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              placeholder="Project name…"
              aria-label="New project name"
              data-testid="new-project-input"
              autoFocus
              className="owca-recessed-slot min-w-0 flex-1 px-2.5 py-1 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              data-testid="new-project-submit"
              className="rat-hand-btn rat-hand-btn-primary h-7 w-7 shrink-0 p-0"
              aria-label="Save project"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
          </form>
        )}
      </div>

      {/* Scrollable Threads + Recent Runs */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2.5 pt-2.5">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="rat-engraved-text text-[11px] font-bold uppercase tracking-[0.06em] text-[var(--muted)]">
            {showArchived ? 'Archived threads' : 'Threads'}
          </span>
          {(archivedCount > 0 || showArchived) && (
            <button
              type="button"
              data-testid="toggle-archived-threads"
              onClick={() => setShowArchived((v) => !v)}
              className="text-[11px] font-semibold text-[var(--accent)] hover:underline cursor-pointer"
            >
              {showArchived ? 'Active' : `Archived (${archivedCount})`}
            </button>
          )}
        </div>

        <div className="relative mb-2">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter threads…"
            aria-label="Filter conversations"
            className="owca-recessed-slot w-full py-1 pl-8 pr-2.5 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
          />
        </div>

        <div
          className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5"
          data-testid="conversation-list"
        >
          {visibleConversations.length === 0 ? (
            <p className="px-2 py-4 text-center text-[12px] text-[var(--muted)]">
              {showArchived ? 'No archived threads.' : 'No matching threads.'}
            </p>
          ) : (
            visibleConversations.map((conv) => {
              const active = conv.id === activeConversationId;
              const isEditing = editingId === conv.id;
              const isConfirmingDelete = confirmDeleteId === conv.id;

              if (isEditing) {
                return (
                  <form
                    key={conv.id}
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleCommitRename(conv.id);
                    }}
                    className="owca-recessed-slot flex items-center gap-1 border-[var(--accent)] px-2 py-1"
                  >
                    <input
                      type="text"
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onBlur={() => handleCommitRename(conv.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelRenameRef.current = true;
                          setEditingId(null);
                          setEditingTitle('');
                        }
                      }}
                      autoFocus
                      aria-label="Rename conversation"
                      className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--ink)] outline-none"
                    />
                  </form>
                );
              }

              if (isConfirmingDelete) {
                return (
                  <div
                    key={conv.id}
                    className="flex items-center justify-between gap-1.5 rounded-lg border border-[var(--danger)]/50 bg-[var(--danger-subtle)] px-2 py-1 text-[11.5px]"
                  >
                    <span className="truncate text-[var(--ink)]">Delete thread?</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteConversation(conv.id);
                          setConfirmDeleteId(null);
                        }}
                        className="rat-hand-btn rat-hand-btn-danger h-6 px-2 text-[11px]"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded px-1.5 py-0.5 text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={conv.id}
                  className={`group flex items-center justify-between gap-1.5 rounded-[8px] px-2 py-1.5 transition-all ${
                    active
                      ? 'border border-[var(--accent)]/45 bg-[var(--accent-subtle)] font-semibold text-[var(--ink)] shadow-[inset_0_1px_0_var(--specular-edge),0_1px_2px_rgba(6,16,24,0.12)]'
                      : 'border border-transparent text-[var(--ink-secondary)] hover:border-[var(--border)] hover:bg-[var(--bg-surface)]/75 hover:text-[var(--ink)]'
                  }`}
                >
                  {active && <HardwareLed tone="teal" size="xs" />}
                  <button
                    type="button"
                    onClick={() => onSelectConversation(conv.id)}
                    className="min-w-0 flex-1 truncate text-left text-[12.5px] cursor-pointer"
                    title={conv.title}
                  >
                    {conv.title}
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={() => {
                        cancelRenameRef.current = false;
                        setEditingId(conv.id);
                        setEditingTitle(conv.title);
                      }}
                      aria-label={`Rename ${conv.title}`}
                      title="Rename"
                      className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onArchiveConversation(conv.id, !conv.archived)}
                      aria-label={conv.archived ? `Restore ${conv.title}` : `Archive ${conv.title}`}
                      title={conv.archived ? 'Restore' : 'Archive'}
                      className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      {conv.archived ? (
                        <ArchiveRestore className="h-3 w-3" />
                      ) : (
                        <Archive className="h-3 w-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(conv.id)}
                      aria-label={`Delete ${conv.title}`}
                      title="Delete"
                      className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--danger)] cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Recent Verified Runs */}
        {topRuns.length > 0 && (
          <div className="owca-seam-t mt-2 shrink-0 pt-2.5 pb-1">
            <div className="mb-1 flex items-center justify-between px-1">
              <span className="rat-engraved-text text-[11px] font-bold uppercase tracking-[0.06em] text-[var(--muted)]">
                Recent runs
              </span>
              <Activity className="h-3 w-3 text-[var(--muted)]" aria-hidden="true" />
            </div>
            <div className="space-y-0.5">
              {topRuns.map((entry) => (
                <button
                  key={entry.task_id}
                  type="button"
                  onClick={() => onInspectRun(entry.task_id)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-surface)]/80 hover:text-[var(--ink)] cursor-pointer"
                  title={`${entry.agent} · ${entry.verdict} · ${entry.seconds}s`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <HardwareLed
                      tone={
                        entry.verdict === 'verified'
                          ? 'green'
                          : entry.verdict === 'rejected'
                            ? 'red'
                            : 'amber'
                      }
                      size="xs"
                    />
                    <span className="truncate font-mono-tabular">{entry.agent}</span>
                  </span>
                  <span
                    className={`shrink-0 font-mono-tabular text-[10.5px] ${
                      entry.verdict === 'verified'
                        ? 'text-[var(--ok)]'
                        : entry.verdict === 'rejected'
                          ? 'text-[var(--danger)]'
                          : 'text-[var(--muted)]'
                    }`}
                  >
                    {entry.verdict} · {entry.seconds}s
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Modular External Tools Section */}
      <div
        data-testid="sidebar-external-tools"
        className="owca-seam-t shrink-0 px-2.5 py-2.5"
      >
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="rat-engraved-text text-[11px] font-bold uppercase tracking-[0.06em] text-[var(--muted)]">
            External tools
          </span>
          <button
            type="button"
            data-testid="sidebar-manage-tools"
            onClick={onManageTools}
            title="Enable or disable external tool modules"
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline cursor-pointer whitespace-nowrap"
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>Manage</span>
          </button>
        </div>

        {enabledTools.length === 0 ? (
          <p className="px-1 py-1 text-[11.5px] text-[var(--muted)]">
            No external tools enabled.
          </p>
        ) : (
          <div className="space-y-0.5">
            {enabledTools.map((tool) => {
              const isOpen = activeToolId === tool.id;
              const itemCount =
                tool.id === 'documents' ? docCount : tool.id === 'notes' ? noteCount : null;
              return (
                <button
                  key={tool.id}
                  type="button"
                  data-testid={`sidebar-tool-${tool.id}`}
                  onClick={() => onOpenTool(tool.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] transition-all cursor-pointer ${
                    isOpen
                      ? 'border border-[var(--accent)]/45 bg-[var(--accent-subtle)] font-semibold text-[var(--ink)] shadow-[inset_0_1px_0_var(--specular-edge)]'
                      : 'border border-transparent text-[var(--ink-secondary)] hover:border-[var(--border)] hover:bg-[var(--bg-surface)]/75 hover:text-[var(--ink)]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <SidebarToolIcon id={tool.id} />
                    <span className="truncate">{tool.shortLabel}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 font-mono-tabular text-[10.5px] text-[var(--muted)]">
                    {itemCount !== null && itemCount > 0 && (
                      <span className="font-semibold text-[var(--ink-secondary)]">{itemCount}</span>
                    )}
                    <span>{tool.slashCommands[0]?.cmd.trim()}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {pendingImport && (
        <div
          role="alertdialog"
          aria-label="Confirm workspace import"
          className="owca-seam-t flex shrink-0 flex-col gap-1.5 border border-[var(--danger)]/40 bg-[var(--danger-subtle)] px-3 py-2 text-[11.5px]"
        >
          <span className="text-[var(--ink)]">
            Replace all threads, projects and notes with <span className="font-medium">{pendingImport.name}</span>? Export
            first to keep what is here now.
          </span>
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setPendingImport(null)}
              className="rounded px-1.5 py-0.5 text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="workspace-import-confirm"
              onClick={() => {
                onImportWorkspace(pendingImport);
                setPendingImport(null);
              }}
              className="rat-hand-btn rat-hand-btn-danger h-6 px-2 text-[11px]"
            >
              Replace
            </button>
          </div>
        </div>
      )}

      {/* Hardware Sync & Backup Plate Footer */}
      <div className="owca-seam-t flex shrink-0 items-center justify-between gap-2 px-3 py-2 text-[11px] text-[var(--muted)]">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <HardwareLed
            tone={syncState === 'synced' ? 'green' : syncState === 'saving' ? 'teal' : 'off'}
            size="xs"
            pulse={syncState === 'saving'}
          />
          <span
            data-testid="workspace-sync-status"
            className={`truncate font-mono-tabular ${
              syncState === 'synced'
                ? 'text-[var(--ok)]'
                : syncState === 'saving'
                  ? 'text-[var(--accent)]'
                  : 'text-[var(--muted)]'
            }`}
            title={
              syncState === 'synced'
                ? 'Synced to local workspace storage'
                : syncState === 'saving'
                  ? 'Saving workspace to disk…'
                  : 'Using browser localStorage fallback'
            }
          >
            {syncState === 'synced'
              ? 'saved locally'
              : syncState === 'saving'
                ? 'saving…'
                : 'browser cache'}
          </span>
        </span>

        <div className="flex shrink-0 items-center gap-1">
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                setPendingImport(file);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            data-testid="workspace-export-btn"
            onClick={onExportWorkspace}
            title="Export workspace JSON backup"
            aria-label="Export workspace JSON backup"
            className="rat-sticker-btn h-6 gap-1 px-1.5 text-[10.5px]"
          >
            <Download className="h-3 w-3" />
            <span>Export</span>
          </button>
          <button
            type="button"
            data-testid="workspace-import-btn"
            onClick={() => importInputRef.current?.click()}
            title="Import workspace JSON backup"
            aria-label="Import workspace JSON backup"
            className="rat-sticker-btn h-6 gap-1 px-1.5 text-[10.5px]"
          >
            <Upload className="h-3 w-3" />
            <span>Import</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
