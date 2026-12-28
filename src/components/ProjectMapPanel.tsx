import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { apiFetch } from '../engine/apiToken';
import {
  matchNodesForSubsystem,
  type ProjectMapPayload,
  type ProjectMapSmartGroup,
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
  const [viewMode, setViewMode] = useState<'overview' | 'detail'>(focusedSubsystemId ? 'detail' : 'overview');
  const [smartGroups, setSmartGroups] = useState<ProjectMapSmartGroup[]>(
    () => projectMap.smartGroups ?? []
  );
  const [groupingBusy, setGroupingBusy] = useState(false);

  useEffect(() => {
    setSmartGroups(projectMap.smartGroups ?? []);
    setViewMode(focusedSubsystemId ? 'detail' : 'overview');
  }, [focusedSubsystemId, projectMap.project, projectMap.smartGroups]);

  const maxFileCount = useMemo(
    () => Math.max(1, ...projectMap.subsystems.map((s) => s.fileCount)),
    [projectMap.subsystems]
  );

  const handleSmartGroup = async () => {
    if (groupingBusy) return;
    const allChatRefs = new Map<string, { id: string; title: string; source: string }>();
    for (const sub of projectMap.subsystems) {
      for (const c of sub.chats) {
        if (!allChatRefs.has(c.id)) allChatRefs.set(c.id, { id: c.id, title: c.title, source: c.source });
      }
    }
    for (const c of projectMap.unassignedChats) {
      if (!allChatRefs.has(c.id)) allChatRefs.set(c.id, { id: c.id, title: c.title, source: c.source });
    }
    for (const n of repoNodes) {
      if (!n.isCollapsedStack && !allChatRefs.has(n.id)) {
        allChatRefs.set(n.id, { id: n.id, title: n.title, source: n.agent || 'rat' });
      }
    }
    const chatList = Array.from(allChatRefs.values()).slice(0, 40);
    if (chatList.length === 0) return;

    setGroupingBusy(true);
    try {
      const res = await apiFetch('/api/rat/project-map/group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: projectMap.project,
          head: projectMap.head,
          chats: chatList,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; groups?: ProjectMapSmartGroup[] };
        if (data.ok && Array.isArray(data.groups)) {
          setSmartGroups(data.groups);
        }
      }
    } catch {
      // Keep existing groups silently when offline
    } finally {
      setGroupingBusy(false);
    }
  };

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
            data-testid="project-map-smart-group-btn"
            disabled={groupingBusy}
            onClick={() => void handleSmartGroup()}
            title="Opt-in: cluster chats into 3-6 feature/topic groups (uses local Ollama / Gemini flash, cached on disk)"
            className="rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {groupingBusy ? 'Grouping…' : 'Smart group'}
          </button>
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

      {/* Visual Repo Map Overview Grid OR Drill-in Subsystem Detail */}
      {projectMap.subsystems.length > 0 ? (
        viewMode === 'overview' ? (
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {/* Opt-in Smart Topic Groups */}
            {smartGroups.length > 0 && (
              <section
                aria-label="Smart chat topic groups"
                className="rounded-[10px] border border-[var(--accent)]/30 bg-[var(--accent-subtle)]/35 p-3 space-y-2"
              >
                <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wide text-[var(--muted)]">
                  <span className="text-[var(--accent)]">Smart topic groups</span>
                  <span>{smartGroups.length} clusters</span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {smartGroups.map((grp) => (
                    <div
                      key={grp.name}
                      className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[12.5px] font-medium text-[var(--ink)] truncate">
                          {grp.name}
                        </span>
                        <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)] shrink-0">
                          {grp.chatIds.length}
                        </span>
                      </div>
                      {grp.summary && (
                        <p className="mt-0.5 text-[11px] text-[var(--muted)] line-clamp-2">
                          {grp.summary}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 2-Column Visual Subsystem Map */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {projectMap.subsystems.map((sub) => {
                const linkedNodes = linkedNodesBySub.get(sub.id) ?? [];
                const totalThreads = Math.max(linkedNodes.length, sub.chats.length);
                const latestCommit = sub.commits[0];
                const hasNeedsYou =
                  linkedNodes.some((n) => n.status === 'needs_you') ||
                  sub.chats.some((c) => c.status === 'needs_you');
                const hasRed =
                  linkedNodes.some((n) => n.status === 'red') ||
                  sub.chats.some((c) => c.status === 'failed');
                const barPct = Math.max(6, Math.round((sub.fileCount / maxFileCount) * 100));

                return (
                  <button
                    key={sub.id}
                    type="button"
                    data-testid={`project-map-sub-${sub.id}`}
                    onClick={() => {
                      setSelectedSubId(sub.id);
                      setViewMode('detail');
                    }}
                    className="group flex flex-col justify-between gap-2.5 rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3.5 text-left transition-colors hover:border-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]/55 cursor-pointer"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5 text-[13.5px] font-semibold text-[var(--ink)]">
                          {(hasNeedsYou || hasRed) && (
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: hasRed ? 'var(--danger)' : 'var(--accent)',
                              }}
                              aria-hidden="true"
                            />
                          )}
                          <span className="truncate">{sub.label}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                          {sub.id}/
                        </span>
                      </div>
                      <p className="line-clamp-2 text-[11.5px] leading-snug text-[var(--muted)]">
                        {sub.brief || sub.description}
                      </p>
                    </div>

                    <div className="space-y-2">
                      <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--border)]/70">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${barPct}%`,
                            backgroundColor: hasRed
                              ? 'var(--danger)'
                              : hasNeedsYou
                                ? 'var(--accent)'
                                : 'var(--ink-secondary)',
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                        <span>{sub.fileCount} files</span>
                        <span>{totalThreads} chats</span>
                      </div>
                      {latestCommit && (
                        <div className="truncate border-t border-[var(--border)]/60 pt-1.5 text-[11px] text-[var(--ink-secondary)]">
                          <span className="mr-1.5 font-mono text-[10.5px] text-[var(--muted)]">
                            {latestCommit.hash}
                          </span>
                          {latestCommit.subject}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)]/55 px-5 py-2">
            <button
              type="button"
              onClick={() => setViewMode('overview')}
              className="text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
            >
              ← All areas ({projectMap.subsystems.length})
            </button>
            {activeSubsystem && (
              <span className="font-mono text-[11.5px] text-[var(--muted)]">
                {activeSubsystem.id}/ · {activeSubsystem.fileCount} files
              </span>
            )}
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
        )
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
