import { useMemo, useState } from 'react';
import { formatStepsSummary, type UnifiedRunItem } from '../engine/runsModel';
import {
  filterRunsBySuperviseTab,
  type SuperviseRunFilter,
} from '../engine/uiMode';
import type { WorkspaceProject } from '../engine/workspaceStore';
import { PWAInstallControl } from './PWAInstallControl';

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
  mapOpen?: boolean;
  onOpenMap?: () => void;
  superviseMode?: boolean;
}

const SUPERVISE_FILTERS: Array<{ id: SuperviseRunFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'attention', label: 'Attention' },
  { id: 'active', label: 'Active' },
];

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
  mapOpen = false,
  onOpenMap,
  superviseMode = false,
}: WorkspaceSidebarProps) {
  const [filter, setFilter] = useState<SuperviseRunFilter>('all');

  const visibleRuns = useMemo(
    () => (superviseMode ? filterRunsBySuperviseTab(runs, filter) : runs),
    [filter, runs, superviseMode]
  );

  return (
    <aside
      data-testid="workspace-sidebar"
      aria-label="Runs"
      className="flex h-full w-[min(272px,84dvw)] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)] text-[14px] md:w-[240px]"
    >
      {/* Project picker + New run */}
      <div className="space-y-2 border-b border-[var(--border)] p-3">
        <select
          aria-label="Project"
          data-testid="project-select"
          value={activeProjectId}
          onChange={(e) => onSelectProject(e.target.value)}
          className={`${
            superviseMode ? 'min-h-[44px]' : ''
          } w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[16px] text-[var(--ink)] outline-none cursor-pointer sm:text-[14px]`}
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
          className={`${
            superviseMode ? 'min-h-[44px]' : 'py-1.5'
          } w-full rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 text-left text-[14px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer`}
        >
          New run
        </button>

        {superviseMode && runs.length > 0 && (
          <div
            role="group"
            aria-label="Filter runs"
            data-testid="sidebar-supervise-filters"
            className="grid grid-cols-3 gap-0.5 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] p-0.5"
          >
            {SUPERVISE_FILTERS.map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  data-testid={`sidebar-filter-${tab.id}`}
                  onClick={() => setFilter(tab.id)}
                  className={`min-h-[44px] rounded-[5px] px-1.5 text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-subtle)] text-[var(--accent)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Single unified list of runs */}
      <nav
        aria-label="Run list"
        data-testid="runs-list"
        className="min-h-0 flex-1 overflow-y-auto p-2"
      >
        {visibleRuns.length === 0 ? (
          <p className="px-2 py-4 text-[13px] text-[var(--muted)]">
            {runs.length === 0 ? 'No runs yet' : 'No runs match this filter'}
          </p>
        ) : (
          <ul className="space-y-0.5">
            {visibleRuns.map((run) => {
              const selected = !settingsOpen && !mapOpen && run.id === selectedRunId;
              const stepsMeta = superviseMode
                ? formatStepsSummary(run.stepsDone, run.stepsTotal)
                : '';
              const extraMeta = superviseMode
                ? [stepsMeta, run.spendText].filter(Boolean).join(' · ')
                : '';
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    data-testid={`run-row-${run.id}`}
                    aria-current={selected ? 'page' : undefined}
                    onClick={() => onSelectRun(run.id)}
                    className={`flex w-full flex-col gap-0.5 rounded-[6px] px-2.5 ${
                      superviseMode ? 'min-h-[48px] justify-center py-2.5' : 'py-2'
                    } text-left transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--accent-subtle)] text-[var(--ink)]'
                        : 'text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="truncate text-[14px] font-medium leading-[1.3]">
                      {run.title}
                    </span>
                    <span className="flex items-center justify-between gap-2 text-[12px] leading-[1.3] tabular-nums">
                      <span className={statusColorClass(run.status)}>
                        {run.isSample ? `Sample · ${run.statusLabel}` : run.statusLabel}
                      </span>
                      {extraMeta && (
                        <span className="truncate text-[11px] text-[var(--muted)]">
                          {extraMeta}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </nav>

      {/* Map, Settings & optional tablet install entry */}
      <div className="space-y-1.5 border-t border-[var(--border)] p-2">
        {superviseMode && <PWAInstallControl variant="compact" superviseMode />}
        {onOpenMap && (
          <button
            type="button"
            data-testid="open-map-btn"
            aria-current={mapOpen ? 'page' : undefined}
            onClick={onOpenMap}
            className={`w-full rounded-[6px] px-2.5 ${
              superviseMode ? 'min-h-[44px]' : 'py-1.5'
            } text-left text-[14px] transition-colors cursor-pointer ${
              mapOpen
                ? 'bg-[var(--accent-subtle)] font-medium text-[var(--ink)]'
                : 'text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]'
            }`}
          >
            Map
          </button>
        )}
        <button
          type="button"
          data-testid="open-settings-btn"
          aria-current={settingsOpen ? 'page' : undefined}
          onClick={onOpenSettings}
          className={`w-full rounded-[6px] px-2.5 ${
            superviseMode ? 'min-h-[44px]' : 'py-1.5'
          } text-left text-[14px] transition-colors cursor-pointer ${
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
