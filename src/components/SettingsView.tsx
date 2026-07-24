import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { WorkspaceConversation, WorkspaceProject } from '../engine/workspaceStore';

interface SettingsViewProps {
  onBack: () => void;
  projects: WorkspaceProject[];
  activeProjectId: string;
  onCreateProject: (name: string) => void;
  onRenameProject: (projectId: string, nextName: string) => void;
  archivedConversations: WorkspaceConversation[];
  onRestoreConversation: (conversationId: string) => void;
  focusNewProject?: boolean;
  stubMode: boolean;
  onToggleStubMode: () => void;
  onExportWorkspace: () => void;
  onImportWorkspace: (file: File) => void;
}

export function SettingsView({
  onBack,
  projects,
  activeProjectId,
  onCreateProject,
  onRenameProject,
  archivedConversations,
  onRestoreConversation,
  focusNewProject = false,
  stubMode,
  onToggleStubMode,
  onExportWorkspace,
  onImportWorkspace,
}: SettingsViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const newProjectInputRef = useRef<HTMLInputElement | null>(null);
  const [newProjectName, setNewProjectName] = useState('');
  const [projectDrafts, setProjectDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (focusNewProject) {
      newProjectInputRef.current?.focus();
    }
  }, [focusNewProject]);

  function handleAddProject(e: FormEvent) {
    e.preventDefault();
    const trimmed = newProjectName.trim();
    if (!trimmed) return;
    onCreateProject(trimmed);
    setNewProjectName('');
  }

  function handleSaveRename(project: WorkspaceProject, e: FormEvent) {
    e.preventDefault();
    const draft = (projectDrafts[project.id] ?? project.name).trim();
    if (!draft || draft === project.name) return;
    onRenameProject(project.id, draft);
    setProjectDrafts((prev) => {
      const next = { ...prev };
      delete next[project.id];
      return next;
    });
  }

  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6 sm:py-6" data-testid="settings-view">
      <div className="mx-auto max-w-[600px] space-y-8">
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-4">
          <h1 className="text-[16px] font-semibold text-[var(--ink)]">Settings</h1>
          <button
            type="button"
            onClick={onBack}
            className="h-7 rounded-[6px] px-2.5 text-[13px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
          >
            Done
          </button>
        </div>

        {/* Projects: create with a real name and rename existing */}
        <section className="space-y-3 border-b border-[var(--border)] pb-6">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Projects</h2>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              Create or rename projects to keep runs separated.
            </p>
          </div>

          <form onSubmit={handleAddProject} className="flex items-center gap-2">
            <input
              ref={newProjectInputRef}
              type="text"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              placeholder="New project name…"
              aria-label="New project name"
              data-testid="new-project-input"
              className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] sm:text-[13px]"
            />
            <button
              type="submit"
              disabled={newProjectName.trim().length === 0}
              data-testid="add-project-btn"
              className="h-8 shrink-0 rounded-[6px] bg-[var(--btn-primary)] px-3 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default"
            >
              Add project
            </button>
          </form>

          <ul className="space-y-2 pt-1" data-testid="settings-project-list">
            {projects.map((project) => {
              const draftValue = projectDrafts[project.id] ?? project.name;
              const isDirty = draftValue.trim().length > 0 && draftValue.trim() !== project.name;
              return (
                <li key={project.id}>
                  <form
                    onSubmit={(e) => handleSaveRename(project, e)}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={draftValue}
                      onChange={(e) =>
                        setProjectDrafts((prev) => ({ ...prev, [project.id]: e.target.value }))
                      }
                      aria-label={`Project name for ${project.name}`}
                      data-testid={`rename-project-input-${project.id}`}
                      className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[16px] text-[var(--ink)] outline-none focus:border-[var(--accent)] focus:bg-[var(--bg)] sm:text-[13px]"
                    />
                    {project.id === activeProjectId && !isDirty && (
                      <span className="shrink-0 text-[12px] text-[var(--muted)]">Active</span>
                    )}
                    {isDirty && (
                      <button
                        type="submit"
                        data-testid={`save-project-btn-${project.id}`}
                        className="h-8 shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        Save
                      </button>
                    )}
                  </form>
                </li>
              );
            })}
          </ul>
        </section>

        {/* Archived runs */}
        <section className="space-y-3 border-b border-[var(--border)] pb-6">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Archived runs</h2>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              Restore archived chats back to the sidebar.
            </p>
          </div>
          {archivedConversations.length === 0 ? (
            <p className="text-[13px] text-[var(--muted)]">No archived runs.</p>
          ) : (
            <ul className="divide-y divide-[var(--border)] rounded-[8px] border border-[var(--border)]" data-testid="archived-runs-list">
              {archivedConversations.map((conv) => {
                const proj = projects.find((p) => p.id === conv.projectId);
                return (
                  <li
                    key={conv.id}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--ink)]">{conv.title}</div>
                      {proj && (
                        <div className="truncate text-[12px] text-[var(--muted)]">{proj.name}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      data-testid={`restore-run-${conv.id}`}
                      onClick={() => onRestoreConversation(conv.id)}
                      className="h-7 shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      Restore
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Workspace backup: Export & Import */}
        <section className="space-y-3 border-b border-[var(--border)] pb-6">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Workspace data</h2>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              Save a backup of your projects and runs as JSON, or restore one from disk.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onExportWorkspace}
              data-testid="settings-export-button"
              className="h-8 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Export
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              data-testid="settings-import-button"
              className="h-8 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Import
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="Import workspace JSON"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportWorkspace(file);
                e.target.value = '';
              }}
            />
          </div>
        </section>

        {/* Stubs */}
        <section className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">Stubs</h2>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              Use local placeholder replies instead of calling live models.
            </p>
          </div>
          <button
            type="button"
            onClick={onToggleStubMode}
            data-testid="settings-stubs-toggle"
            className={`h-8 shrink-0 rounded-[6px] px-3 text-[13px] font-medium cursor-pointer ${
              stubMode
                ? 'bg-[var(--btn-primary)] text-white hover:opacity-90'
                : 'border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {stubMode ? 'Turn off' : 'Turn on'}
          </button>
        </section>
      </div>
    </div>
  );
}
