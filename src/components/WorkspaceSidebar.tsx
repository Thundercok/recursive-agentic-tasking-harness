import type { UnifiedRunItem } from '../engine/runsModel';
import type { WorkspaceProject } from '../engine/workspaceStore';

interface WorkspaceSidebarProps {
  projects: WorkspaceProject[];
  activeProjectId: string;
  onSelectProject: (projectId: string) => void;
  runs: UnifiedRunItem[];
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
  onNewRun: () => void;
  settingsOpen: boolean;
  onOpenSettings: () => void;
}

function statusColorClass(status: string): string {
  if (status === 'needs_you') return 'text-[var(--warning)]';
  if (status === 'failed') return 'text-[var(--danger)]';
  return 'text-[var(--muted)]';
}

export function WorkspaceSidebar({
  projects,
  activeProjectId,
  onSelectProject,
  runs,
  selectedRunId,
  onSelectRun,
  onNewRun,
  settingsOpen,
  onOpenSettings,
}: WorkspaceSidebarProps) {
  return (
    <aside
      data-testid="workspace-sidebar"
      aria-label="Runs"
      className="flex h-full w-[min(260px,82dvw)] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)] text-[14px] md:w-[240px]"
    >
      {/* Project picker + New run */}
      <div className="space-y-2 border-b border-[var(--border)] p-3">
        <select
          aria-label="Project"
          data-testid="project-select"
          value={activeProjectId}
          onChange={(e) => onSelectProject(e.target.value)}
          className="w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[16px] text-[var(--ink)] outline-none cursor-pointer sm:text-[14px]"
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          data-testid="new-run-btn"
          onClick={onNewRun}
          className="w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-left text-[14px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          New run
        </button>
      </div>

      {/* Single unified list of runs */}
      <nav
        aria-label="Run list"
        data-testid="runs-list"
        className="min-h-0 flex-1 overflow-y-auto p-2"
      >
        {runs.length === 0 ? (
          <p className="px-2 py-4 text-[13px] text-[var(--muted)]">No runs yet</p>
        ) : (
          <ul className="space-y-0.5">
            {runs.map((run) => {
              const selected = !settingsOpen && run.id === selectedRunId;
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    data-testid={`run-row-${run.id}`}
                    aria-current={selected ? 'page' : undefined}
                    onClick={() => onSelectRun(run.id)}
                    className={`flex w-full flex-col gap-0.5 rounded-[6px] px-2.5 py-2 text-left transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--accent-subtle)] text-[var(--ink)]'
                        : 'text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="truncate text-[14px] font-medium leading-[1.3]">
                      {run.title}
                    </span>
                    <span
                      className={`text-[12px] leading-[1.3] ${statusColorClass(run.status)}`}
                    >
                      {run.isSample ? `Sample · ${run.statusLabel}` : run.statusLabel}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </nav>

      {/* Settings entry */}
      <div className="border-t border-[var(--border)] p-2">
        <button
          type="button"
          data-testid="open-settings-btn"
          aria-current={settingsOpen ? 'page' : undefined}
          onClick={onOpenSettings}
          className={`w-full rounded-[6px] px-2.5 py-1.5 text-left text-[14px] transition-colors cursor-pointer ${
            settingsOpen
              ? 'bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
              : 'text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]'
          }`}
        >
          Settings
        </button>
      </div>
    </aside>
  );
}
