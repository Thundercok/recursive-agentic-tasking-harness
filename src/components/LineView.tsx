import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  STEPS,
  STEP_NAMES,
  buildHarnessDiagnosis,
  buildRepoRailItems,
  buildStepSignals,
  countLiveByStep,
  extractWaitsFor,
  filterProjects,
  formatMinutes,
  groupJobsByRepo,
  pickInitialJobId,
  selectScopedView,
  sumCounts,
  summarizeScopeSubtitle,
  type LineData,
  type LineJob,
  type LineScope,
  type Step,
} from '../engine/line';

export interface LineViewProps {
  data: LineData;
  isSample: boolean;
  loading: boolean;
  onRefresh: () => void;
  onOpenJob: (job: LineJob) => void;
  onOpenRuns: () => void;
  onOpenSettings: () => void;
  onPreviewSample?: () => void;
  openedSampleJob?: { id: string; note: string } | null;
  renderPromptInput: () => ReactNode;
}

function ledgerBarFill(tone: 'neutral' | 'warning' | 'danger' | 'accent'): string {
  switch (tone) {
    case 'accent':
      return 'var(--accent)';
    case 'warning':
      return 'var(--warning)';
    case 'danger':
      return 'var(--danger)';
    case 'neutral':
      return 'var(--muted)';
  }
}

function ledgerMetricColor(tone: 'neutral' | 'warning' | 'danger' | 'accent'): string {
  switch (tone) {
    case 'accent':
      return 'text-[var(--accent)]';
    case 'warning':
      return 'text-[var(--warning)]';
    case 'danger':
      return 'text-[var(--danger)]';
    case 'neutral':
      return 'text-[var(--muted)]';
  }
}

function scopeHeading(scope: LineScope): string {
  if (scope.kind === 'waiting') return 'Waiting on you';
  if (scope.kind === 'repo') return scope.project;
  return 'Everything';
}

export function LineView({
  data,
  isSample,
  loading,
  onRefresh,
  onOpenJob,
  onOpenRuns,
  onOpenSettings,
  onPreviewSample,
  openedSampleJob,
  renderPromptInput,
}: LineViewProps) {
  const [scope, setScope] = useState<LineScope>({ kind: 'everything' });
  const [selectedJobId, setSelectedJobId] = useState<string | null>(() => {
    const initial = selectScopedView(data.projects, null);
    return pickInitialJobId(initial.jobs);
  });
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [focusedStep, setFocusedStep] = useState<Step | null>(null);
  const [expandedQuietRepos, setExpandedQuietRepos] = useState<Record<string, boolean>>({});
  const [hasUserInteracted, setHasUserInteracted] = useState(false);

  const railRepos = useMemo(() => buildRepoRailItems(data.projects), [data.projects]);

  const totalWaiting = useMemo(
    () => railRepos.reduce((sum, r) => sum + r.waitingCount, 0),
    [railRepos]
  );

  const totalActive = useMemo(
    () => railRepos.reduce((sum, r) => sum + r.waitingCount + r.activeCount, 0),
    [railRepos]
  );

  const totalTurnsAll = useMemo(() => sumCounts(data.projects).turns, [data.projects]);

  const selectedRepoName = scope.kind === 'repo' ? scope.project : null;

  const scopedProjects = useMemo(
    () => filterProjects(data.projects, selectedRepoName),
    [data.projects, selectedRepoName]
  );

  const scopedCounts = useMemo(() => sumCounts(scopedProjects), [scopedProjects]);

  const grouped = useMemo(() => groupJobsByRepo(data.projects, scope), [data.projects, scope]);

  const scopedView = useMemo(
    () => selectScopedView(data.projects, selectedRepoName),
    [data.projects, selectedRepoName]
  );

  const liveByStep = useMemo(() => {
    const visibleJobs =
      scope.kind === 'waiting'
        ? grouped.allVisibleJobs
        : scopedView.jobs;
    return countLiveByStep(visibleJobs);
  }, [grouped.allVisibleJobs, scope.kind, scopedView.jobs]);

  const signals = useMemo(
    () => buildStepSignals(scopedCounts, scopedView.jobsByStep),
    [scopedCounts, scopedView.jobsByStep]
  );

  const diagnosisSentence = useMemo(
    () => buildHarnessDiagnosis(scopedCounts, scopedView.jobsByStep, focusedStep),
    [focusedStep, scopedCounts, scopedView.jobsByStep]
  );

  const subtitle = useMemo(
    () => summarizeScopeSubtitle(data.projects, scope),
    [data.projects, scope]
  );

  // Auto-select the longest-waiting needs_you job on initial arrival before user interacts.
  useEffect(() => {
    if (hasUserInteracted) return;
    setSelectedJobId(pickInitialJobId(grouped.allVisibleJobs));
  }, [grouped.allVisibleJobs, hasUserInteracted]);

  // Keep selectedJobId valid if the current scope or refreshed data no longer contains it.
  useEffect(() => {
    if (selectedJobId && !grouped.allVisibleJobs.some((j) => j.id === selectedJobId)) {
      setSelectedJobId(null);
    }
  }, [grouped.allVisibleJobs, selectedJobId]);

  // Esc folds diagnostics or clears selected job so the editorial PromptInput appears cleanly.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (diagnosticsOpen) {
        setDiagnosticsOpen(false);
        setFocusedStep(null);
        return;
      }
      if (selectedJobId !== null) {
        setHasUserInteracted(true);
        setSelectedJobId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [diagnosticsOpen, selectedJobId]);

  const selectedJob = useMemo(
    () =>
      selectedJobId
        ? grouped.allVisibleJobs.find((j) => j.id === selectedJobId) ?? null
        : null,
    [grouped.allVisibleJobs, selectedJobId]
  );

  const handleSelectScope = (nextScope: LineScope) => {
    setHasUserInteracted(true);
    setScope(nextScope);
    const nextGrouped = groupJobsByRepo(data.projects, nextScope);
    if (!selectedJobId || !nextGrouped.allVisibleJobs.some((j) => j.id === selectedJobId)) {
      setSelectedJobId(pickInitialJobId(nextGrouped.allVisibleJobs));
    }
  };

  const handleNewJob = () => {
    setHasUserInteracted(true);
    setSelectedJobId(null);
    setDiagnosticsOpen(false);
    setFocusedStep(null);
  };

  const handleToggleStation = (step: Step) => {
    if (diagnosticsOpen && focusedStep === step) {
      setDiagnosticsOpen(false);
      setFocusedStep(null);
    } else {
      setDiagnosticsOpen(true);
      setFocusedStep(step);
    }
  };

  const handleToggleDiagnostics = () => {
    if (diagnosticsOpen) {
      setDiagnosticsOpen(false);
      setFocusedStep(null);
    } else {
      setDiagnosticsOpen(true);
      setFocusedStep(null);
    }
  };

  const handleToggleJob = (jobId: string) => {
    setHasUserInteracted(true);
    setSelectedJobId((prev) => (prev === jobId ? null : jobId));
  };

  const toggleQuietRepo = (project: string) => {
    setExpandedQuietRepos((prev) => ({ ...prev, [project]: !prev[project] }));
  };

  const renderJobRow = (job: LineJob) => {
    const isSelected = selectedJob?.id === job.id;
    const isNeedsYou = job.state === 'needs_you';
    const waitsFor = extractWaitsFor(job);
    const isQueued = job.state === 'queued';

    const stationClass = isNeedsYou
      ? 'font-medium text-[var(--accent)]'
      : job.state === 'running'
        ? 'text-[var(--ink-secondary)]'
        : 'text-[var(--muted)]';

    return (
      <button
        key={job.id}
        type="button"
        data-testid={`line-job-${job.id}`}
        aria-pressed={isSelected}
        onClick={() => handleToggleJob(job.id)}
        className={`flex w-full items-baseline justify-between gap-4 py-3 text-left cursor-pointer ${
          isQueued && waitsFor ? 'pl-5 pr-2' : 'px-2'
        } ${
          isSelected
            ? 'bg-[var(--bg-subtle)]'
            : 'bg-transparent hover:bg-[var(--bg-hover)]/60'
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14.5px] font-medium leading-[1.4] text-[var(--ink)]">
            {job.title}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12.5px] leading-[1.45] text-[var(--muted)]">
            {waitsFor ? (
              <>
                <span>{job.agent}</span>
                <span aria-hidden="true">·</span>
                <span>↳ waits for {waitsFor}</span>
              </>
            ) : (
              <>
                <span>{job.agent}</span>
                {job.note && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{job.note}</span>
                  </>
                )}
              </>
            )}
            {job.relation && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[var(--warning)]">{job.relation}</span>
              </>
            )}
          </div>
        </div>

        <span className={`shrink-0 whitespace-nowrap text-[13px] ${stationClass}`}>
          {STEP_NAMES[job.step]}
        </span>
      </button>
    );
  };

  return (
    <div
      data-testid="line-view"
      className="flex min-h-0 flex-1 overflow-hidden bg-[var(--bg)] text-[var(--ink)]"
    >
      {/* Single quiet 208px desktop left rail */}
      <aside
        data-testid="line-rail"
        aria-label="Line navigation"
        className="hidden w-[208px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)] md:flex"
      >
        {/* Top: New job button */}
        <div className="px-3 pt-4 pb-3">
          <button
            type="button"
            data-testid="line-rail-new-job"
            onClick={handleNewJob}
            className="flex w-full items-center justify-between rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <span>New job</span>
            <span className="font-mono text-[11px] font-normal text-[var(--muted)]">Esc</span>
          </button>
        </div>

        {/* Primary views */}
        <nav aria-label="Views" className="space-y-0.5 px-2 pb-4">
          <button
            type="button"
            data-testid="line-scope-waiting"
            aria-current={scope.kind === 'waiting' ? 'page' : undefined}
            onClick={() => handleSelectScope({ kind: 'waiting' })}
            className={`flex w-full items-center justify-between rounded-[6px] px-2.5 py-1.5 text-[13.5px] cursor-pointer ${
              scope.kind === 'waiting'
                ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)]'
            }`}
          >
            <span className="truncate">Waiting on you</span>
            {totalWaiting > 0 && (
              <span
                data-testid="line-rail-waiting-count"
                className="ml-2 shrink-0 text-[12px] font-medium tabular-nums text-[var(--accent)]"
              >
                {totalWaiting}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="line-scope-everything"
            aria-current={scope.kind === 'everything' ? 'page' : undefined}
            onClick={() => handleSelectScope({ kind: 'everything' })}
            className={`flex w-full items-center justify-between rounded-[6px] px-2.5 py-1.5 text-[13.5px] cursor-pointer ${
              scope.kind === 'everything'
                ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)]'
            }`}
          >
            <span className="truncate">Everything</span>
            {totalActive > 0 && (
              <span className="ml-2 shrink-0 text-[12px] tabular-nums text-[var(--muted)]">
                {totalActive}
              </span>
            )}
          </button>
        </nav>

        {/* Repositories list */}
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          <div className="px-2.5 pb-1.5 text-[12px] font-medium text-[var(--muted)]">
            Repositories
          </div>
          <ul className="space-y-0.5" data-testid="line-rail-repos">
            {railRepos.map((repo) => {
              const active = scope.kind === 'repo' && scope.project === repo.project;
              return (
                <li key={repo.project}>
                  <button
                    type="button"
                    data-testid={`line-repo-${repo.project}`}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => handleSelectScope({ kind: 'repo', project: repo.project })}
                    className={`flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-[13.5px] cursor-pointer ${
                      active
                        ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)]'
                    }`}
                  >
                    <span className="truncate">{repo.project}</span>
                    {repo.waitingCount > 0 ? (
                      <span className="shrink-0 text-[12px] font-medium text-[var(--accent)]">
                        you
                      </span>
                    ) : repo.activeCount > 0 ? (
                      <span className="shrink-0 text-[12px] tabular-nums text-[var(--muted)]">
                        {repo.activeCount}
                      </span>
                    ) : repo.allFinished ? (
                      <span
                        aria-label="All jobs finished"
                        className="shrink-0 text-[12px] text-[var(--muted)]"
                      >
                        ✓
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Bottom navigation: Chat runs & Settings */}
        <div className="space-y-0.5 border-t border-[var(--border)] p-2">
          <button
            type="button"
            data-testid="line-rail-runs"
            onClick={onOpenRuns}
            className="w-full rounded-[6px] px-2.5 py-1.5 text-left text-[13.5px] text-[var(--muted)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)] cursor-pointer"
          >
            Chat runs
          </button>
          <button
            type="button"
            data-testid="line-rail-settings"
            onClick={onOpenSettings}
            className="w-full rounded-[6px] px-2.5 py-1.5 text-left text-[13.5px] text-[var(--muted)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--ink)] cursor-pointer"
          >
            Settings
          </button>
        </div>
      </aside>

      {/* Centered Editorial Paper Sheet */}
      <main className="flex min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden bg-[var(--bg)]">
        {/* Compact mobile scope bar (< 768px) — single horizontal scrollable strip, zero page overflow */}
        <div
          role="navigation"
          aria-label="Filter scope"
          data-testid="line-mobile-scope-bar"
          className="flex shrink-0 items-center gap-4 overflow-x-auto border-b border-[var(--border)] bg-[var(--bg-sidebar)]/60 px-4 py-2 text-[13.5px] md:hidden"
        >
          <button
            type="button"
            aria-current={scope.kind === 'everything' ? 'page' : undefined}
            onClick={() => handleSelectScope({ kind: 'everything' })}
            className={`shrink-0 whitespace-nowrap cursor-pointer ${
              scope.kind === 'everything'
                ? 'font-medium text-[var(--ink)] underline decoration-[var(--ink)] underline-offset-4'
                : 'text-[var(--muted)]'
            }`}
          >
            Everything
          </button>
          <button
            type="button"
            aria-current={scope.kind === 'waiting' ? 'page' : undefined}
            onClick={() => handleSelectScope({ kind: 'waiting' })}
            className={`inline-flex shrink-0 items-baseline gap-1.5 whitespace-nowrap cursor-pointer ${
              scope.kind === 'waiting'
                ? 'font-medium text-[var(--ink)] underline decoration-[var(--ink)] underline-offset-4'
                : 'text-[var(--muted)]'
            }`}
          >
            <span>Waiting</span>
            {totalWaiting > 0 && (
              <span className="text-[12px] font-medium tabular-nums text-[var(--accent)]">
                {totalWaiting}
              </span>
            )}
          </button>
          {railRepos.map((repo) => {
            const active = scope.kind === 'repo' && scope.project === repo.project;
            return (
              <button
                key={repo.project}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => handleSelectScope({ kind: 'repo', project: repo.project })}
                className={`inline-flex shrink-0 items-baseline gap-1.5 whitespace-nowrap cursor-pointer ${
                  active
                    ? 'font-medium text-[var(--ink)] underline decoration-[var(--ink)] underline-offset-4'
                    : 'text-[var(--muted)]'
                }`}
              >
                <span>{repo.project}</span>
                {repo.waitingCount > 0 ? (
                  <span className="text-[11.5px] font-medium text-[var(--accent)]">you</span>
                ) : repo.activeCount > 0 ? (
                  <span className="text-[11.5px] tabular-nums text-[var(--muted)]">
                    {repo.activeCount}
                  </span>
                ) : repo.allFinished ? (
                  <span className="text-[11.5px] text-[var(--muted)]">✓</span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* One generous centered editorial sheet */}
        <div className="mx-auto w-full max-w-[780px] px-5 pt-7 pb-16 sm:px-10 sm:pt-11">
          {/* Masthead */}
          <header className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
              <h1
                data-testid="line-masthead-title"
                className="font-editorial text-[28px] font-normal leading-[1.2] tracking-[-0.015em] text-[var(--ink)]"
              >
                {scopeHeading(scope)}
              </h1>

              <div className="flex shrink-0 items-baseline gap-4 text-[13px] text-[var(--muted)]">
                {isSample && (
                  <span data-testid="line-sample-badge" className="whitespace-nowrap">
                    Sample data
                  </span>
                )}
                <button
                  type="button"
                  data-testid="line-refresh-btn"
                  disabled={loading}
                  onClick={onRefresh}
                  className="whitespace-nowrap text-[var(--muted)] hover:text-[var(--ink)] hover:underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                >
                  {loading ? 'Refreshing…' : 'Refresh'}
                </button>
              </div>
            </div>

            <p data-testid="line-masthead-subtitle" className="text-[14px] text-[var(--muted)]">
              {subtitle}
            </p>
          </header>

          {/* Quiet 5-Step Horizon along a single 1px hairline */}
          <section
            aria-label="Live process horizon"
            data-testid="line-horizon"
            className="mt-6 border-y border-[var(--border)] py-3"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                {STEPS.map((step, idx) => {
                  const counts = liveByStep[step];
                  const isFocused = diagnosticsOpen && focusedStep === step;
                  const countValue = step === 'you' ? counts.needsYou : counts.live;

                  return (
                    <span key={step} className="inline-flex items-baseline gap-2.5">
                      <button
                        type="button"
                        data-testid={`line-step-${step}`}
                        aria-expanded={isFocused}
                        onClick={() => handleToggleStation(step)}
                        className={`inline-flex items-baseline gap-1.5 whitespace-nowrap text-[13.5px] cursor-pointer ${
                          isFocused
                            ? 'font-medium text-[var(--ink)] underline decoration-[var(--ink)] underline-offset-4'
                            : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                        }`}
                      >
                        <span>{STEP_NAMES[step]}</span>
                        {countValue > 0 && (
                          <span
                            className={`text-[12.5px] tabular-nums ${
                              step === 'you'
                                ? 'font-medium text-[var(--accent)]'
                                : 'text-[var(--muted)]'
                            }`}
                          >
                            {countValue}
                          </span>
                        )}
                      </button>
                      {idx < STEPS.length - 1 && (
                        <span aria-hidden="true" className="text-[12px] text-[var(--border)]">
                          —
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>

              <button
                type="button"
                data-testid="line-diagnostics-toggle"
                aria-expanded={diagnosticsOpen}
                onClick={handleToggleDiagnostics}
                className="shrink-0 whitespace-nowrap text-[13px] tabular-nums text-[var(--muted)] hover:text-[var(--ink)] hover:underline underline-offset-4 cursor-pointer"
              >
                {scopedCounts.turns > 0
                  ? `Past ${scopedCounts.turns} ${scopedCounts.turns === 1 ? 'turn' : 'turns'}`
                  : 'No turns recorded'}
              </button>
            </div>
          </section>

          {/* On-Demand Harness Diagnostics (collapsed by default) */}
          {diagnosticsOpen && (
            <section
              aria-label="Harness diagnostics"
              data-testid="line-diagnostics-ledger"
              className="border-b border-[var(--border)] py-5"
            >
              <div className="flex items-baseline justify-between gap-4">
                <p
                  data-testid="line-diagnostics-sentence"
                  className="text-[14.5px] leading-[1.55] text-[var(--ink)]"
                >
                  {diagnosisSentence}
                </p>
                <button
                  type="button"
                  data-testid="line-diagnostics-hide"
                  onClick={() => {
                    setDiagnosticsOpen(false);
                    setFocusedStep(null);
                  }}
                  className="shrink-0 text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline underline-offset-4 cursor-pointer"
                >
                  Hide
                </button>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-5">
                {signals.map((sig) => {
                  const isFocused = focusedStep === sig.step;
                  const barPct =
                    sig.intensity > 0 ? Math.max(12, Math.round(sig.intensity * 100)) : 0;
                  return (
                    <button
                      key={sig.step}
                      type="button"
                      onClick={() =>
                        setFocusedStep((prev) => (prev === sig.step ? null : sig.step))
                      }
                      className="flex flex-col gap-1.5 text-left cursor-pointer"
                    >
                      <span
                        className={`text-[12.5px] ${
                          isFocused
                            ? 'font-semibold text-[var(--ink)]'
                            : 'font-medium text-[var(--ink-secondary)]'
                        }`}
                      >
                        {sig.name}
                      </span>
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 100 3"
                        preserveAspectRatio="none"
                        className="h-[3px] w-full"
                      >
                        <rect x={0} y={0} width={100} height={3} fill="var(--border)" />
                        {barPct > 0 && (
                          <rect
                            x={0}
                            y={0}
                            width={barPct}
                            height={3}
                            fill={ledgerBarFill(sig.tone)}
                          />
                        )}
                      </svg>
                      <span
                        className={`text-[12px] leading-[1.35] tabular-nums ${ledgerMetricColor(
                          sig.tone
                        )}`}
                      >
                        {sig.metric}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Inline Editorial Focus Memo OR unchanged PromptInput */}
          <section
            aria-live="polite"
            data-testid="line-focus-panel"
            className="mt-7"
          >
            {selectedJob ? (
              <div
                data-testid="line-job-detail"
                className={`py-1 pl-5 ${
                  selectedJob.state === 'needs_you'
                    ? 'border-l-2 border-[var(--accent)]'
                    : 'border-l border-[var(--ink)]'
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-1.5 font-mono text-[12px] text-[var(--muted)]">
                  <span>{selectedJob.project}</span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedJob.agent}</span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      selectedJob.state === 'needs_you' ? 'text-[var(--accent)]' : undefined
                    }
                  >
                    {STEP_NAMES[selectedJob.step]}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedJob.note || formatMinutes(selectedJob.minutes)}</span>
                </div>

                <p
                  data-testid="line-job-headline"
                  className="mt-2 font-editorial text-[20px] font-normal leading-[1.45] text-[var(--ink)]"
                >
                  {selectedJob.question || selectedJob.summary}
                </p>

                {selectedJob.question &&
                  selectedJob.summary &&
                  selectedJob.summary !== selectedJob.question && (
                    <p className="mt-1.5 text-[14px] leading-[1.55] text-[var(--ink-secondary)]">
                      {selectedJob.summary}
                    </p>
                  )}

                {selectedJob.relation && (
                  <p className="mt-1.5 text-[13px] text-[var(--warning)]">
                    {selectedJob.relation}
                  </p>
                )}

                <div className="mt-4 flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    data-testid="line-open-chat-btn"
                    onClick={() => onOpenJob(selectedJob)}
                    className="rounded-[7px] bg-[var(--btn-primary)] px-4 py-1.5 text-[13.5px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer"
                  >
                    Open chat
                  </button>
                  <button
                    type="button"
                    data-testid="line-new-job-btn"
                    onClick={handleNewJob}
                    className="text-[13px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline underline-offset-4 cursor-pointer"
                  >
                    New job
                  </button>
                </div>

                {openedSampleJob && openedSampleJob.id === selectedJob.id && (
                  <p
                    role="status"
                    data-testid="line-open-sample-note"
                    className="mt-3 text-[13px] text-[var(--muted)]"
                  >
                    {openedSampleJob.note}
                  </p>
                )}
              </div>
            ) : (
              <div data-testid="line-prompt-panel" className="space-y-3">
                <h2 className="font-editorial text-[19px] font-normal text-[var(--ink)]">
                  What should RAT do?
                </h2>
                {renderPromptInput()}
              </div>
            )}
          </section>

          {/* Grouped Repository Sections */}
          <section aria-label="Repositories" className="mt-10 space-y-8">
            {grouped.activeGroups.length === 0 && grouped.quietGroups.length === 0 ? (
              <div className="space-y-2 border-t border-[var(--border)] pt-5">
                <p data-testid="line-jobs-empty" className="text-[14px] text-[var(--muted)]">
                  {scope.kind === 'waiting'
                    ? 'Nothing needs your answer right now.'
                    : scope.kind === 'repo'
                      ? `No active jobs in ${scope.project} right now.`
                      : 'No active jobs right now.'}
                </p>
                {!isSample && totalTurnsAll === 0 && onPreviewSample && (
                  <button
                    type="button"
                    data-testid="line-preview-sample-btn"
                    onClick={() => {
                      setHasUserInteracted(false);
                      setScope({ kind: 'everything' });
                      setDiagnosticsOpen(false);
                      setFocusedStep(null);
                      onPreviewSample();
                    }}
                    className="text-[13.5px] font-medium text-[var(--accent)] hover:underline underline-offset-4 cursor-pointer"
                  >
                    Preview sample data
                  </button>
                )}
              </div>
            ) : (
              <>
                {grouped.activeGroups.map((group) => {
                  const metaParts: string[] = [];
                  if (group.waitingCount > 0) metaParts.push(`${group.waitingCount} waiting`);
                  if (group.activeCount > 0) metaParts.push(`${group.activeCount} active`);
                  if (metaParts.length === 0 && group.finishedCount > 0) {
                    metaParts.push(`${group.finishedCount} finished`);
                  }

                  return (
                    <div
                      key={group.project}
                      data-testid={`line-group-${group.project}`}
                    >
                      <div className="flex items-baseline justify-between gap-3 border-b border-[var(--border)] pb-2">
                        <button
                          type="button"
                          onClick={() =>
                            handleSelectScope(
                              scope.kind === 'repo' && scope.project === group.project
                                ? { kind: 'everything' }
                                : { kind: 'repo', project: group.project }
                            )
                          }
                          className="font-editorial text-[18px] font-normal text-[var(--ink)] hover:text-[var(--accent)] cursor-pointer"
                        >
                          {group.project}
                        </button>
                        <span className="text-[12px] tabular-nums text-[var(--muted)]">
                          {metaParts.join(' · ')}
                        </span>
                      </div>

                      <div className="divide-y divide-[var(--border)]">
                        {group.jobs.map((job) => renderJobRow(job))}
                      </div>
                    </div>
                  );
                })}

                {/* Collapsed all-finished repositories at the bottom */}
                {grouped.quietGroups.length > 0 && (
                  <div
                    data-testid="line-quiet-groups"
                    className="space-y-1 border-t border-[var(--border)] pt-4"
                  >
                    {grouped.quietGroups.map((group) => {
                      const isExpanded = Boolean(expandedQuietRepos[group.project]);
                      return (
                        <div key={group.project} data-testid={`line-quiet-${group.project}`}>
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={() => toggleQuietRepo(group.project)}
                            className="flex w-full items-baseline justify-between gap-3 py-1.5 text-left text-[13.5px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                          >
                            <span>
                              {group.project} — {group.finishedSummary}
                            </span>
                            <span className="shrink-0 text-[12px]">
                              {isExpanded ? 'Hide' : 'Show'}
                            </span>
                          </button>

                          {isExpanded && (
                            <div className="mt-1 divide-y divide-[var(--border)] border-t border-[var(--border)]">
                              {group.jobs.map((job) => renderJobRow(job))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

export default LineView;
