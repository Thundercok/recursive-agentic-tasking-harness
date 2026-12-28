import { useMemo, useState, type CSSProperties } from 'react';
import {
  matchNodesForSubsystem,
  type ProjectMapPayload,
  type ProjectMapSubsystem,
} from '../engine/projectMap';
import { formatNodeStatusLabel, type WorkNode } from '../engine/workGraph';

interface ProjectMapPanelProps {
  projectMap: ProjectMapPayload;
  loading: boolean;
  repoNodes: readonly WorkNode[];
  focusedSubsystemId?: string | null;
  briefLoadingId: string | null;
  customWidthPx?: number | null;
  onRefresh: () => void;
  onGenerateBrief: (subsystem: ProjectMapSubsystem) => void;
  onJumpToNode: (nodeId: string) => void;
  onClose: () => void;
}

function statusDot(status: WorkNode['status'] | string): string {
  switch (status) {
    case 'needs_you':
      return 'var(--accent)';
    case 'running':
      return '#2E6B4E';
    case 'red':
    case 'failed':
      return 'var(--danger)';
    case 'queued':
      return 'var(--warning)';
    default:
      return 'var(--muted)';
  }
}

export function ProjectMapPanel({
  projectMap,
  loading,
  repoNodes,
  focusedSubsystemId,
  briefLoadingId,
  customWidthPx,
  onRefresh,
  onGenerateBrief,
  onJumpToNode,
  onClose,
}: ProjectMapPanelProps) {
  const [selectedSubId, setSelectedSubId] = useState<string | null>(focusedSubsystemId ?? null);

  const effectiveSelectedId = useMemo(() => {
    if (selectedSubId && projectMap.subsystems.some((s) => s.id === selectedSubId)) {
      return selectedSubId;
    }
    if (focusedSubsystemId && projectMap.subsystems.some((s) => s.id === focusedSubsystemId)) {
      return focusedSubsystemId;
    }
    return projectMap.subsystems[0]?.id ?? null;
  }, [focusedSubsystemId, projectMap.subsystems, selectedSubId]);

  const activeSubsystem = useMemo(
    () => projectMap.subsystems.find((s) => s.id === effectiveSelectedId) ?? null,
    [effectiveSelectedId, projectMap.subsystems]
  );

  const linkedNodesBySub = useMemo(() => {
    const map = new Map<string, WorkNode[]>();
    for (const sub of projectMap.subsystems) {
      map.set(sub.id, matchNodesForSubsystem(sub, repoNodes));
    }
    return map;
  }, [projectMap.subsystems, repoNodes]);

  const activeLinkedNodes = activeSubsystem
    ? linkedNodesBySub.get(activeSubsystem.id) ?? []
    : [];

  return (
    <aside
      aria-label="Repository project map"
      data-testid="project-map-panel"
      style={
        customWidthPx
          ? ({ '--wg-chat-w': `${customWidthPx}px` } as CSSProperties)
          : undefined
      }
      className={`fixed inset-y-0 right-0 z-40 flex h-full w-full shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-[-8px_0_28px_rgba(20,20,19,0.06)] md:static md:z-10 md:border-l-0 ${
        customWidthPx
          ? 'max-w-[920px] md:w-[var(--wg-chat-w)]'
          : 'max-w-[660px] md:w-[48%] lg:w-[50%]'
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--muted)]">
            <span>Project map · 0 tokens</span>
            {projectMap.head && (
              <>
                <span aria-hidden="true">·</span>
                <span>{projectMap.source === 'live' ? `HEAD ${projectMap.head}` : 'Sample graph'}</span>
              </>
            )}
            {projectMap.dirtyFiles > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[var(--warning)]">{projectMap.dirtyFiles} dirty</span>
              </>
            )}
          </div>
          <h2 className="mt-0.5 font-editorial text-[20px] font-normal leading-snug tracking-[-0.01em] text-[var(--ink)]">
            {projectMap.project}
          </h2>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="project-map-refresh-btn"
            disabled={loading}
            onClick={onRefresh}
            className="rounded-[6px] border border-[var(--border)] px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:opacity-50 cursor-pointer"
          >
            {loading ? 'Scanning…' : 'Refresh'}
          </button>
          <button
            type="button"
            data-testid="project-map-close"
            aria-label="Close project map"
            onClick={onClose}
            className="rounded-[6px] px-2 py-1 text-[16px] leading-none text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
          >
            ×
          </button>
        </div>
      </div>

      {/* Subsystem Selector Strip */}
      {projectMap.subsystems.length > 0 ? (
        <>
          <div className="border-b border-[var(--border)] bg-[var(--bg-subtle)]/55 px-5 py-2.5">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Repository subsystems">
              {projectMap.subsystems.map((sub) => {
                const selected = sub.id === effectiveSelectedId;
                const linkedCount = (linkedNodesBySub.get(sub.id) ?? []).length;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    data-testid={`project-map-sub-${sub.id}`}
                    onClick={() => setSelectedSubId(sub.id)}
                    className={`flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
                      selected
                        ? 'border-[var(--ink)] bg-[var(--bg)] font-medium text-[var(--ink)] shadow-[0_1px_2px_rgba(20,20,19,0.06)]'
                        : 'border-[var(--border)] bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <span>{sub.label}</span>
                    <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                      {sub.fileCount}f{linkedCount > 0 ? ` · ${linkedCount}n` : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active Subsystem Detail */}
          {activeSubsystem && (
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {/* Subsystem Summary + Opt-in Brief */}
              <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-subtle)]/45 p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-[15px] font-medium text-[var(--ink)]">
                        {activeSubsystem.label}
                      </h3>
                      <span className="font-mono text-[11.5px] text-[var(--muted)]">
                        {activeSubsystem.id}/
                      </span>
                    </div>
                    <p className="mt-0.5 text-[12.5px] text-[var(--ink-secondary)]">
                      {activeSubsystem.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid={`project-map-brief-btn-${activeSubsystem.id}`}
                    disabled={briefLoadingId === activeSubsystem.id}
                    onClick={() => onGenerateBrief(activeSubsystem)}
                    className="shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50 cursor-pointer"
                  >
                    {briefLoadingId === activeSubsystem.id
                      ? 'Summarizing…'
                      : activeSubsystem.brief
                        ? 'Refresh brief'
                        : 'Generate brief'}
                  </button>
                </div>

                {activeSubsystem.brief ? (
                  <div
                    data-testid={`project-map-brief-body-${activeSubsystem.id}`}
                    className="mt-3 rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-[12.5px] leading-relaxed whitespace-pre-line text-[var(--ink)]"
                  >
                    {activeSubsystem.brief}
                  </div>
                ) : (
                  <p className="mt-2.5 text-[11.5px] text-[var(--muted)]">
                    No cached brief yet — click <span className="font-medium text-[var(--ink-secondary)]">Generate brief</span> only when you want an on-demand summary.
                  </p>
                )}

                {activeSubsystem.sampleFiles.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {activeSubsystem.sampleFiles.map((fp) => (
                      <span
                        key={fp}
                        className="rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
                      >
                        {fp}
                      </span>
                    ))}
                  </div>
                )}
              </section>

              {/* Linked Active Work Graph Nodes (Jump & Zoom directly onto canvas!) */}
              <section>
                <div className="mb-2 flex items-center justify-between">
                  <h4 className="font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                    Active Work Graph nodes ({activeLinkedNodes.length})
                  </h4>
                </div>
                {activeLinkedNodes.length === 0 ? (
                  <div className="rounded-[8px] border border-dashed border-[var(--border)] px-3 py-2.5 text-[12px] text-[var(--muted)]">
                    No active graph nodes currently touch <span className="font-mono">{activeSubsystem.id}/</span>.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {activeLinkedNodes.map((node) => (
                      <button
                        key={node.id}
                        type="button"
                        data-testid={`project-map-node-${node.id}`}
                        onClick={() => onJumpToNode(node.id)}
                        className="flex w-full items-start justify-between gap-3 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-left transition-colors hover:border-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]/70 cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="inline-block h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: statusDot(node.status) }}
                              aria-hidden="true"
                            />
                            <span className="truncate text-[13px] font-medium text-[var(--ink)]">
                              {node.title}
                            </span>
                          </div>
                          {node.summary && (
                            <p className="mt-0.5 line-clamp-1 text-[11.5px] text-[var(--muted)]">
                              {node.summary}
                            </p>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">
                          {formatNodeStatusLabel(node)} →
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              {/* Recent Commits */}
              {activeSubsystem.commits.length > 0 && (
                <section>
                  <h4 className="mb-2 font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                    Recent activity ({activeSubsystem.commits.length})
                  </h4>
                  <div className="divide-y divide-[var(--border)] rounded-[8px] border border-[var(--border)] bg-[var(--bg)]">
                    {activeSubsystem.commits.map((c, idx) => (
                      <div
                        key={`${c.hash}-${idx}`}
                        className="flex items-baseline justify-between gap-3 px-3 py-2 text-[12px]"
                      >
                        <div className="min-w-0 flex-1 truncate text-[var(--ink)]">
                          <span className="mr-2 font-mono text-[11px] text-[var(--muted)]">
                            {c.hash}
                          </span>
                          <span>{c.subject}</span>
                        </div>
                        {c.age && (
                          <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
                            {c.age}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Live Cross-Tool Chats (when live backend returns historical RAT / Claude chats) */}
              {projectMap.source === 'live' && activeSubsystem.chats.length > 0 && (
                <section>
                  <h4 className="mb-2 font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                    Linked threads ({activeSubsystem.chats.length})
                  </h4>
                  <div className="divide-y divide-[var(--border)] rounded-[8px] border border-[var(--border)] bg-[var(--bg)]">
                    {activeSubsystem.chats.slice(0, 6).map((ch) => (
                      <div
                        key={`${ch.source}:${ch.id}`}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: statusDot(ch.status) }}
                            aria-hidden="true"
                          />
                          <span className="truncate text-[var(--ink)]">{ch.title}</span>
                        </div>
                        <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
                          {ch.source}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <p className="text-[13.5px] text-[var(--ink-secondary)]">
            No subsystems discovered yet for <span className="font-mono">{projectMap.project}</span>.
          </p>
          <p className="mt-1 text-[12px] text-[var(--muted)]">
            {projectMap.reason || 'Add files or nodes to populate the subsystem map.'}
          </p>
        </div>
      )}
    </aside>
  );
}
