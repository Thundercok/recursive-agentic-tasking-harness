import { useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  FolderPlus,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  WorkspaceConversation,
  WorkspaceProject,
} from '../engine/workspaceStore';
import { ChuotMark } from './ChuotMark';

interface WorkspaceSidebarProps {
  open: boolean;
  onClose: () => void;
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
}

/**
 * Floating Notebook Pocket Drawer for Projects & Conversations.
 * Opens cleanly on demand (⌘B or header trigger) so the main handmade desk stays airy.
 */
export function WorkspaceSidebar({
  open,
  onClose,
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
}: WorkspaceSidebarProps) {
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  if (!open) return null;

  const projectConversations = conversations.filter((c) => c.projectId === activeProject.id);
  const archivedCount = projectConversations.filter((c) => c.archived).length;
  const visibleConversations = projectConversations.filter((c) => {
    if (c.archived !== showArchived) return false;
    if (!search.trim()) return true;
    return c.title.toLowerCase().includes(search.trim().toLowerCase());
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
    if (editingTitle.trim()) {
      onRenameConversation(convId, editingTitle);
    }
    setEditingId(null);
    setEditingTitle('');
  }

  return (
    <div
      className="fixed inset-0 z-40 flex p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Projects and conversations"
    >
      <div
        className="fixed inset-0 bg-[rgba(34,27,20,0.28)] backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        data-testid="workspace-sidebar"
        className="rat-sheet workspace-fade-in relative z-10 flex h-full w-full max-w-[300px] flex-col overflow-hidden text-[13px] select-none"
      >
        {/* Top brand + new thread */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3.5">
          <div className="flex items-center gap-2">
            <ChuotMark className="h-7 w-7 shrink-0" />
            <span className="font-hand text-[22px] leading-none text-[var(--ink)]">
              Notebooks
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="sidebar-new-chat"
              onClick={() => {
                onCreateConversation();
                onClose();
              }}
              title="New conversation"
              className="rat-hand-btn rat-hand-btn-primary h-7 px-2.5 font-hand text-[14.5px]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notebooks drawer"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Project Switcher */}
        <div className="border-b border-[var(--border)] px-4 py-3">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-hand text-[15px] text-[var(--muted)]">Project</span>
            <button
              type="button"
              data-testid="new-project-toggle"
              onClick={() => setCreatingProject((v) => !v)}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] text-[var(--accent)] hover:bg-[var(--accent-subtle)] cursor-pointer"
            >
              <FolderPlus className="h-3 w-3" />
              <span>New project</span>
            </button>
          </div>

          <div className="relative">
            <select
              aria-label="Active project"
              data-testid="project-select"
              value={activeProject.id}
              onChange={(e) => onSelectProject(e.target.value)}
              className="w-full appearance-none rounded-xl border border-[var(--border-ink)] bg-[var(--sticker)] py-1.5 pl-3 pr-8 text-[13px] font-medium text-[var(--ink)] outline-none focus:border-[var(--accent)] cursor-pointer"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]"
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
                data-testid="new-project-input"
                autoFocus
                className="min-w-0 flex-1 rounded-xl border border-[var(--border-ink)] bg-[var(--sticker)] px-2.5 py-1 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                data-testid="new-project-submit"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-fg)] cursor-pointer"
                aria-label="Save project"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
            </form>
          )}
        </div>

        {/* Conversations List */}
        <div className="flex min-h-0 flex-1 flex-col px-3 pt-3 pb-3">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="font-hand text-[15px] text-[var(--muted)]">
              {showArchived ? 'Archived threads' : 'Conversations'}
            </span>
            {(archivedCount > 0 || showArchived) && (
              <button
                type="button"
                data-testid="toggle-archived-threads"
                onClick={() => setShowArchived((v) => !v)}
                className="text-[11.5px] text-[var(--accent)] hover:underline cursor-pointer"
              >
                {showArchived ? 'Active' : `Archived (${archivedCount})`}
              </button>
            )}
          </div>

          <div className="relative mb-2.5">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter threads…"
              aria-label="Filter conversations"
              className="w-full rounded-full border border-[var(--border)] bg-[var(--sticker)] py-1.5 pl-8 pr-3 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div
            className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5"
            data-testid="conversation-list"
          >
            {visibleConversations.length === 0 ? (
              <p className="px-2 py-6 text-center text-[12px] text-[var(--muted)]">
                {showArchived ? 'No archived conversations.' : 'No matching conversations.'}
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
                      className="flex items-center gap-1 rounded-xl border border-[var(--accent)] bg-[var(--sticker)] px-2.5 py-1.5"
                    >
                      <input
                        type="text"
                        value={editingTitle}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onBlur={() => handleCommitRename(conv.id)}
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
                      className="flex items-center justify-between gap-1.5 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-subtle)] px-2.5 py-1.5 text-[11.5px]"
                    >
                      <span className="truncate text-[var(--ink)]">Delete thread?</span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteConversation(conv.id);
                            setConfirmDeleteId(null);
                          }}
                          className="rounded-full bg-[var(--danger)] px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-full px-1.5 py-0.5 text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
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
                    className={`group flex items-center justify-between gap-1 rounded-xl px-2.5 py-2 transition-colors ${
                      active
                        ? 'bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectConversation(conv.id);
                        onClose();
                      }}
                      className="min-w-0 flex-1 truncate text-left text-[12.5px] cursor-pointer"
                      title={conv.title}
                    >
                      {conv.title}
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(conv.id);
                          setEditingTitle(conv.title);
                        }}
                        aria-label={`Rename ${conv.title}`}
                        title="Rename"
                        className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--sticker)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onArchiveConversation(conv.id, !conv.archived)}
                        aria-label={conv.archived ? `Restore ${conv.title}` : `Archive ${conv.title}`}
                        title={conv.archived ? 'Restore' : 'Archive'}
                        className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--sticker)] hover:text-[var(--ink)] cursor-pointer"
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
                        className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--sticker)] hover:text-[var(--danger)] cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
