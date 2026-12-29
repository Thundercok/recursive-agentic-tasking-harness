import { useEffect, useRef, useState, type FormEvent } from 'react';
import { applyLook, applyTheme, readLook, readTheme, type Look, type Theme } from '../engine/look';
import type { WorkspaceConversation, WorkspaceProject } from '../engine/workspaceStore';
import { PWAInstallControl } from './PWAInstallControl';

interface SettingsViewProps {
  onBack: () => void;
  projects: WorkspaceProject[];
  activeProjectId: string;
  onCreateProject: (name: string) => void;
  onRenameProject: (projectId: string, nextName: string) => void;
  archivedConversations: WorkspaceConversation[];
  onRestoreConversation: (conversationId: string) => void;
  focusNewProject?: boolean;
  superviseMode?: boolean;
  keepAwakeEnabled?: boolean;
  wakeLockSupported?: boolean;
  onToggleKeepAwake?: () => void;
  stubMode: boolean;
  onToggleStubMode: () => void;
  onExportWorkspace: () => void;
  onImportWorkspace: (file: File) => void;
}

interface LookRowProps<T extends string> {
  title: string;
  hint: string;
  options: Record<T, string>;
  value: T;
  testId: string;
  buttonHeight: string;
  onPick: (value: T) => void;
}

/** One choice about how the Desk is drawn. It shows at once and is kept. */
function LookRow<T extends string>({ title, hint, options, value, testId, buttonHeight, onPick }: LookRowProps<T>) {
  return (
    <section className="flex items-start justify-between gap-4 border-b border-[var(--border)] pb-6">
      <div>
        <h2 className="text-[14px] font-semibold text-[var(--ink)]">{title}</h2>
        <p className="mt-1 text-[13px] text-[var(--muted)]">{hint}</p>
      </div>
      <div className="flex shrink-0 gap-1.5">
        {(Object.keys(options) as T[]).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={value === name}
            data-testid={`${testId}-${name}`}
            onClick={() => onPick(name)}
            className={`${buttonHeight} rounded-[6px] px-3.5 text-[13px] font-medium cursor-pointer ${
              value === name
                ? 'bg-[var(--btn-primary)] text-[var(--btn-primary-ink)]'
                : 'border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {options[name]}
          </button>
        ))}
      </div>
    </section>
  );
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
  superviseMode = false,
  keepAwakeEnabled = true,
  wakeLockSupported = false,
  onToggleKeepAwake,
  stubMode,
  onToggleStubMode,
  onExportWorkspace,
  onImportWorkspace,
}: SettingsViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const newProjectInputRef = useRef<HTMLInputElement | null>(null);
  const [look, setLook] = useState<Look>(() => readLook(window.localStorage));
  const [theme, setTheme] = useState<Theme>(() => readTheme(window.localStorage));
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

  const controlH = superviseMode ? 'min-h-[44px]' : 'h-8';
  const compactH = superviseMode ? 'min-h-[44px]' : 'h-7';

  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6 sm:py-6" data-testid="settings-view">
      <div className="mx-auto max-w-[600px] space-y-8">
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-4">
          <h1 className="text-[16px] font-semibold text-[var(--ink)]">Settings</h1>
          <button
            type="button"
            onClick={onBack}
            className={`${compactH} rounded-[6px] px-3 text-[13px] whitespace-nowrap text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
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
              className={`${controlH} min-w-0 flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:border-[var(--accent)] sm:text-[13px]`}
            />
            <button
              type="submit"
              disabled={newProjectName.trim().length === 0}
              data-testid="add-project-btn"
              className={`${controlH} shrink-0 rounded-[6px] bg-[var(--btn-primary)] px-3.5 text-[13px] font-medium whitespace-nowrap text-white hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-default`}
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
                      className={`${controlH} min-w-0 flex-1 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 text-[16px] text-[var(--ink)] outline-none focus:border-[var(--accent)] focus:bg-[var(--bg)] sm:text-[13px]`}
                    />
                    {project.id === activeProjectId && !isDirty && (
                      <span className="shrink-0 text-[12px] text-[var(--muted)]">Active</span>
                    )}
                    {isDirty && (
                      <button
                        type="submit"
                        data-testid={`save-project-btn-${project.id}`}
                        className={`${controlH} shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[12px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer`}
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
                      className={`${compactH} shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[12px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer`}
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
              className={`${controlH} rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[13px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer`}
            >
              Export
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              data-testid="settings-import-button"
              className={`${controlH} rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[13px] font-medium whitespace-nowrap text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer`}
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

        {/* Tablet & home-screen installation */}
        <section className="space-y-4 border-b border-[var(--border)] pb-6" data-testid="settings-device-section">
          <div className="space-y-2.5">
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--ink)]">Home screen app</h2>
              <p className="mt-1 text-[13px] text-[var(--muted)]">
                Install RAT Desk as a standalone app for full-screen tablet supervision.
              </p>
            </div>
            <PWAInstallControl variant="settings" superviseMode={superviseMode} />
          </div>

          {onToggleKeepAwake && (
            <div className="flex items-start justify-between gap-4 pt-1">
              <div>
                <h3 className="text-[13px] font-semibold text-[var(--ink)]">
                  Keep screen awake
                </h3>
                <p className="mt-0.5 text-[13px] text-[var(--muted)]">
                  {wakeLockSupported
                    ? 'Prevent the tablet display from sleeping while Supervise Mode monitors an active run.'
                    : 'Prevents screen sleep during active runs on browsers with Wake Lock support.'}
                </p>
              </div>
              <button
                type="button"
                aria-pressed={keepAwakeEnabled}
                onClick={onToggleKeepAwake}
                data-testid="settings-keep-awake-toggle"
                className={`${controlH} shrink-0 rounded-[6px] px-3.5 text-[13px] font-medium whitespace-nowrap cursor-pointer ${
                  keepAwakeEnabled
                    ? 'bg-[var(--btn-primary)] text-white hover:opacity-90'
                    : 'border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {keepAwakeEnabled ? 'On' : 'Off'}
              </button>
            </div>
          )}
        </section>

        {/* Look */}
        <LookRow
          title="Colours"
          hint="Dark or light, whatever the computer is set to."
          options={{ dark: 'Dark', light: 'Light' }}
          value={theme}
          testId="settings-theme"
          buttonHeight={controlH}
          onPick={(next) => {
            applyTheme(next);
            setTheme(next);
          }}
        />
        <LookRow
          title="Graph"
          hint="Areas on six-sided tiles, or in plain boxes."
          options={{ map: 'Tiles', paper: 'Boxes' }}
          value={look}
          testId="settings-look"
          buttonHeight={controlH}
          onPick={(next) => {
            applyLook(next);
            setLook(next);
          }}
        />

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
            className={`${controlH} shrink-0 rounded-[6px] px-3.5 text-[13px] font-medium whitespace-nowrap cursor-pointer ${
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
