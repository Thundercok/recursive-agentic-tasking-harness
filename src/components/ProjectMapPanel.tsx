import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { apiFetch } from '../engine/apiToken';
import {
  buildFallbackCapabilityGraph,
  normalizeCapabilityGraphPayload,
  type CapabilityGraphPayload,
  type CapabilityNode,
} from '../engine/capabilityGraph';
import {
  type ProjectMapPayload,
  type ProjectMapSmartGroup,
  type ProjectMapSubsystem,
} from '../engine/projectMap';
import type { WorkNode } from '../engine/workGraph';
import { CapabilityGraphView } from './CapabilityGraphView';

interface ProjectMapPanelProps {
  projectMap: ProjectMapPayload;
  loading: boolean;
  liveAvailable?: boolean;
  repoNodes: readonly WorkNode[];
  focusedSubsystemId?: string | null;
  briefLoadingId: string | null;
  customWidthPx?: number | null;
  onRefresh: () => void;
  onGenerateBrief: (subsystem: ProjectMapSubsystem) => void;
  onJumpToNode: (nodeId: string) => void;
  onClose: () => void;
}

function statusDot(status: string): string {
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
  liveAvailable = false,
  repoNodes,
  focusedSubsystemId,
  briefLoadingId,
  customWidthPx,
  onRefresh,
  onGenerateBrief,
  onJumpToNode,
  onClose,
}: ProjectMapPanelProps) {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [smartGroups, setSmartGroups] = useState<ProjectMapSmartGroup[]>(
    () => projectMap.smartGroups ?? []
  );
  const [groupingBusy, setGroupingBusy] = useState(false);

  // Ref-backed cache for /api/rat/capability-graph (0 polling, 0 duplicate fetches, 0 effect loops)
  const capCacheRef = useRef<Record<string, CapabilityGraphPayload>>({});
  const capInFlightRef = useRef<Set<string>>(new Set());
  const [liveCapGraph, setLiveCapGraph] = useState<CapabilityGraphPayload | null>(
    () => capCacheRef.current[projectMap.project] ?? null
  );
  const [capLoading, setCapLoading] = useState(false);

  const fetchCapabilityGraph = useCallback(
    async (projectName: string, force = false) => {
      if (!liveAvailable || !projectName) return;
      if (capInFlightRef.current.has(projectName)) return;
      if (!force && capCacheRef.current[projectName]) {
        setLiveCapGraph(capCacheRef.current[projectName]);
        return;
      }
      capInFlightRef.current.add(projectName);
      setCapLoading(true);
      try {
        const res = await apiFetch(
          `/api/rat/capability-graph?project=${encodeURIComponent(projectName)}`
        );
        if (!res.ok) return;
        const data: unknown = await res.json();
        const normalized = normalizeCapabilityGraphPayload(data);
        if (normalized && normalized.nodes.length > 0) {
          capCacheRef.current[projectName] = normalized;
          setLiveCapGraph(normalized);
        }
      } catch {
        // Offline / sample fallback remains active seamlessly
      } finally {
        capInFlightRef.current.delete(projectName);
        setCapLoading(false);
      }
    },
    [liveAvailable]
  );

  // Sync cached smart groups without resetting selected capability node
  useEffect(() => {
    setSmartGroups(projectMap.smartGroups ?? []);
  }, [projectMap.smartGroups]);

  // Reset view & load cached or live capability graph strictly when repo changes
  useEffect(() => {
    const cached = capCacheRef.current[projectMap.project] ?? null;
    setLiveCapGraph(cached);
    setSelectedNodeId(null);
    if (liveAvailable && !cached) {
      void fetchCapabilityGraph(projectMap.project, false);
    }
  }, [fetchCapabilityGraph, liveAvailable, projectMap.project]);

  const fallbackCapGraph = useMemo(
    () => buildFallbackCapabilityGraph(projectMap.project, repoNodes),
    [projectMap.project, repoNodes]
  );

  const activeGraph = useMemo<CapabilityGraphPayload>(() => {
    if (liveCapGraph && liveCapGraph.project === projectMap.project && liveCapGraph.nodes.length > 0) {
      return liveCapGraph;
    }
    return fallbackCapGraph;
  }, [fallbackCapGraph, liveCapGraph, projectMap.project]);

  // Honor focusedSubsystemId from Cmd+K if it matches a capability node id
  useEffect(() => {
    if (!focusedSubsystemId) return;
    if (activeGraph.nodes.some((n) => n.id === focusedSubsystemId)) {
      setSelectedNodeId(focusedSubsystemId);
    }
  }, [activeGraph.nodes, focusedSubsystemId]);

  const selectedNode = useMemo<CapabilityNode | null>(
    () => (selectedNodeId ? activeGraph.nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [activeGraph.nodes, selectedNodeId]
  );

  const selectedDeps = useMemo(() => {
    if (!selectedNode) return { imports: [] as Array<{ node: CapabilityNode; weight: number }>, usedBy: [] as Array<{ node: CapabilityNode; weight: number }> };
    const byId = new Map(activeGraph.nodes.map((n) => [n.id, n]));
    const imports: Array<{ node: CapabilityNode; weight: number }> = [];
    const usedBy: Array<{ node: CapabilityNode; weight: number }> = [];
    for (const e of activeGraph.edges) {
      if (e.from === selectedNode.id) {
        const dst = byId.get(e.to);
        if (dst) imports.push({ node: dst, weight: e.weight });
      } else if (e.to === selectedNode.id) {
        const src = byId.get(e.from);
        if (src) usedBy.push({ node: src, weight: e.weight });
      }
    }
    return { imports, usedBy };
  }, [activeGraph.edges, activeGraph.nodes, selectedNode]);

  // Optional matching cached brief from projectMap subsystems (if one exists)
  const matchingSubsystem = useMemo<ProjectMapSubsystem | null>(() => {
    if (!selectedNode) return null;
    const direct = projectMap.subsystems.find((s) => s.id === selectedNode.id);
    if (direct) return direct;
    return {
      id: selectedNode.id,
      label: selectedNode.label,
      description: `${selectedNode.fileCount} files in ${selectedNode.label}`,
      fileCount: selectedNode.fileCount,
      sampleFiles: selectedNode.files.slice(0, 8),
      commits: selectedNode.commits.map((c) => ({ hash: c.hash, subject: c.subject, age: c.when })),
      chats: selectedNode.chats.map((ch) => ({
        source: 'rat',
        id: ch.id,
        title: ch.title,
        updated_at: 0,
        archive_key: `node:${ch.id}`,
        status: ch.status,
        archived: ch.archived,
      })),
      brief: null,
      briefUpdatedAt: null,
    };
  }, [projectMap.subsystems, selectedNode]);

  const handleSmartGroup = async () => {
    if (groupingBusy) return;
    const allChatRefs = new Map<string, { id: string; title: string; source: string }>();
    for (const n of activeGraph.nodes) {
      for (const c of n.chats) {
        if (!allChatRefs.has(c.id)) allChatRefs.set(c.id, { id: c.id, title: c.title, source: 'rat' });
      }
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
          head: activeGraph.head || projectMap.head,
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

  const handleRefreshAll = () => {
    delete capCacheRef.current[projectMap.project];
    if (liveAvailable) {
      void fetchCapabilityGraph(projectMap.project, true);
    }
    onRefresh();
  };

  const isScanning = loading || capLoading;
  const displayHead = activeGraph.head || projectMap.head;

  return (
    <aside
      aria-label="Repository project map"
      data-testid="project-map-panel"
      style={
        customWidthPx
          ? ({ '--wg-chat-w': `${customWidthPx}px` } as CSSProperties)
          : undefined
      }
      className={`fixed inset-y-0 right-0 z-40 flex h-full w-full shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-[-8px_0_24px_rgba(20,20,19,0.06)] md:static md:z-10 md:border-l-0 ${
        customWidthPx
          ? 'max-w-[920px] md:w-[var(--wg-chat-w)]'
          : 'max-w-[720px] md:w-[50%] lg:w-[54%]'
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--muted)]">
            <span>Capability map · 0 tokens</span>
            {displayHead && (
              <>
                <span aria-hidden="true">·</span>
                <span>{activeGraph.source === 'live' ? `HEAD ${displayHead}` : 'Sample graph'}</span>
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
            disabled={isScanning}
            onClick={handleRefreshAll}
            className="rounded-[6px] border border-[var(--border)] px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:opacity-50 cursor-pointer"
          >
            {isScanning ? 'Scanning…' : 'Refresh'}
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

      {/* Primary View: Capability Dependency Graph OR Drill-in Domain Detail */}
      {selectedNode ? (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)]/55 px-5 py-2">
            <button
              type="button"
              data-testid="project-map-back-btn"
              onClick={() => setSelectedNodeId(null)}
              className="text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
            >
              ← All areas ({activeGraph.nodes.length})
            </button>
            <span className="font-mono text-[11.5px] text-[var(--muted)]">
              {selectedNode.id} · {selectedNode.fileCount} {selectedNode.fileCount === 1 ? 'file' : 'files'}
            </span>
          </div>

          <div
            data-testid="capability-node-detail"
            className="flex-1 overflow-y-auto px-5 py-4 space-y-5"
          >
            {/* Domain Header + Opt-in Brief + AST Dependencies */}
            <section className="rounded-[10px] border border-[var(--border)] bg-[var(--bg-subtle)]/45 p-3.5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[15.5px] font-medium text-[var(--ink)]">
                      {selectedNode.label}
                    </h3>
                    <span className="font-mono text-[11px] text-[var(--muted)]">
                      {selectedNode.id}
                    </span>
                  </div>
                  <p className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                    {selectedNode.fileCount} files · {selectedNode.chats.length} tied {selectedNode.chats.length === 1 ? 'chat' : 'chats'}
                  </p>
                </div>
                {matchingSubsystem && (
                  <button
                    type="button"
                    data-testid={`project-map-brief-btn-${selectedNode.id}`}
                    disabled={briefLoadingId === selectedNode.id}
                    onClick={() => onGenerateBrief(matchingSubsystem)}
                    className="shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50 cursor-pointer"
                  >
                    {briefLoadingId === selectedNode.id
                      ? 'Summarizing…'
                      : matchingSubsystem.brief
                        ? 'Refresh brief'
                        : 'Generate brief'}
                  </button>
                )}
              </div>

              {matchingSubsystem?.brief && (
                <div
                  data-testid={`project-map-brief-body-${selectedNode.id}`}
                  className="rounded-[7px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-[12.5px] leading-relaxed whitespace-pre-line text-[var(--ink)]"
                >
                  {matchingSubsystem.brief}
                </div>
              )}

              {/* Clickable AST Import Neighbors */}
              {(selectedDeps.imports.length > 0 || selectedDeps.usedBy.length > 0) && (
                <div className="space-y-2 border-t border-[var(--border)]/70 pt-2.5">
                  {selectedDeps.imports.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10.5px] text-[var(--muted)] mr-0.5">
                        Imports →
                      </span>
                      {selectedDeps.imports.map(({ node, weight }) => (
                        <button
                          key={node.id}
                          type="button"
                          onClick={() => setSelectedNodeId(node.id)}
                          className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11.5px] text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                        >
                          <span>{node.label}</span>
                          <span className="font-mono text-[10px] text-[var(--muted)]">{weight}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {selectedDeps.usedBy.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10.5px] text-[var(--muted)] mr-0.5">
                        Used by ←
                      </span>
                      {selectedDeps.usedBy.map(({ node, weight }) => (
                        <button
                          key={node.id}
                          type="button"
                          onClick={() => setSelectedNodeId(node.id)}
                          className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                        >
                          <span>{node.label}</span>
                          <span className="font-mono text-[10px] text-[var(--muted)]">{weight}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Tied Chats (Strictly Real Diff-Tied Chats — Never Invented) */}
            <section>
              <h4 className="mb-2 font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                Tied chats ({selectedNode.chats.length})
              </h4>
              {selectedNode.chats.length === 0 ? (
                <div className="rounded-[8px] border border-dashed border-[var(--border)] px-3 py-2.5 text-[12px] text-[var(--muted)]">
                  No chats tied to <span className="font-medium text-[var(--ink-secondary)]">{selectedNode.label}</span> yet.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {selectedNode.chats.map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      data-testid={`project-map-node-${ch.id}`}
                      onClick={() => onJumpToNode(ch.id)}
                      className="flex w-full items-center justify-between gap-3 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-left transition-colors hover:border-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]/70 cursor-pointer"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className="inline-block h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: statusDot(ch.status) }}
                          aria-hidden="true"
                        />
                        <span className="truncate text-[13px] font-medium text-[var(--ink)]">
                          {ch.title}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">
                        {ch.archived ? 'archived' : ch.status.replace('_', ' ')} →
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* Recent Commits */}
            {selectedNode.commits.length > 0 && (
              <section>
                <h4 className="mb-2 font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                  Recent commits ({selectedNode.commits.length})
                </h4>
                <div className="divide-y divide-[var(--border)] rounded-[8px] border border-[var(--border)] bg-[var(--bg)]">
                  {selectedNode.commits.map((c, idx) => (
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
                      {c.when && (
                        <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
                          {c.when}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Domain Files */}
            {selectedNode.files.length > 0 && (
              <section>
                <h4 className="mb-2 font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                  Files ({selectedNode.fileCount})
                </h4>
                <div className="flex flex-wrap gap-1.5">
                  {selectedNode.files.map((fp) => (
                    <span
                      key={fp}
                      className="rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
                    >
                      {fp}
                    </span>
                  ))}
                </div>
              </section>
            )}
          </div>
        </>
      ) : (
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Primary Interactive Capability Dependency Graph */}
          <CapabilityGraphView
            nodes={activeGraph.nodes}
            edges={activeGraph.edges}
            selectedNodeId={selectedNodeId}
            onSelectNode={(id) => setSelectedNodeId(id)}
          />

          {/* Opt-in Smart Topic Groups (only when explicitly generated or cached) */}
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
        </div>
      )}
    </aside>
  );
}
