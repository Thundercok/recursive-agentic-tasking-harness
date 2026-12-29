import { useMemo, type CSSProperties } from 'react';
import type { CapabilityGraphPayload, CapabilityNode } from '../engine/capabilityGraph';
import type { ProjectMapSubsystem } from '../engine/projectMap';
import type { WorkNode } from '../engine/workGraph';

interface DomainInspectorDrawerProps {
  domain: CapabilityNode;
  graph: CapabilityGraphPayload;
  workNodes: readonly WorkNode[];
  subsystemBrief?: ProjectMapSubsystem | null;
  briefLoadingId: string | null;
  customWidthPx?: number | null;
  onSelectDomain: (domainId: string) => void;
  onJumpToWorkNode: (nodeId: string) => void;
  onStartTaskInDomain: (domain: CapabilityNode) => void;
  onGenerateBrief: (subsystem: ProjectMapSubsystem) => void;
  onRefreshGraph: () => void;
  onClose: () => void;
}

function statusIndicatorColor(status: string): string {
  switch (status) {
    case 'needs_you':
      return 'var(--accent)';
    case 'running':
      return 'var(--ok)';
    case 'red':
    case 'failed':
      return 'var(--danger)';
    case 'queued':
      return 'var(--warning)';
    default:
      return 'var(--muted)';
  }
}

export function DomainInspectorDrawer({
  domain,
  graph,
  workNodes,
  subsystemBrief,
  briefLoadingId,
  customWidthPx,
  onSelectDomain,
  onJumpToWorkNode,
  onStartTaskInDomain,
  onGenerateBrief,
  onRefreshGraph,
  onClose,
}: DomainInspectorDrawerProps) {
  const deps = useMemo(() => {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const imports: Array<{ node: CapabilityNode; weight: number }> = [];
    const usedBy: Array<{ node: CapabilityNode; weight: number }> = [];
    for (const e of graph.edges) {
      if (e.from === domain.id) {
        const dst = byId.get(e.to);
        if (dst) imports.push({ node: dst, weight: e.weight });
      } else if (e.to === domain.id) {
        const src = byId.get(e.from);
        if (src) usedBy.push({ node: src, weight: e.weight });
      }
    }
    imports.sort((a, b) => b.weight - a.weight || a.node.label.localeCompare(b.node.label));
    usedBy.sort((a, b) => b.weight - a.weight || a.node.label.localeCompare(b.node.label));
    return { imports, usedBy };
  }, [domain.id, graph.edges, graph.nodes]);

  const briefTarget = useMemo<ProjectMapSubsystem>(() => {
    if (subsystemBrief) return subsystemBrief;
    return {
      id: domain.id,
      label: domain.label,
      description: `${domain.fileCount} files in ${domain.label}`,
      fileCount: domain.fileCount,
      sampleFiles: domain.files.slice(0, 10),
      commits: domain.commits.map((c) => ({ hash: c.hash, subject: c.subject, age: c.when })),
      chats: domain.chats.map((ch) => ({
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
  }, [domain, subsystemBrief]);

  const workNodeIds = useMemo(() => new Set(workNodes.map((w) => w.id)), [workNodes]);
  const extraTiedChats = useMemo(
    () => domain.chats.filter((ch) => !workNodeIds.has(ch.id)),
    [domain.chats, workNodeIds]
  );

  return (
    <aside
      aria-label={`${domain.label} domain inspector`}
      data-testid="domain-inspector-drawer"
      style={
        customWidthPx
          ? ({ '--wg-chat-w': `${customWidthPx}px` } as CSSProperties)
          : undefined
      }
      className={`fixed inset-y-0 right-0 z-40 flex h-full w-full shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-[-8px_0_24px_rgba(20,20,19,0.06)] md:static md:z-10 md:border-l-0 ${
        customWidthPx
          ? 'max-w-[780px] md:w-[var(--wg-chat-w)]'
          : 'max-w-[540px] md:w-[420px] lg:w-[460px]'
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[var(--muted)] tabular-nums">
            <span>{domain.id}</span>
            <span aria-hidden="true">·</span>
            <span>
              {domain.fileCount} {domain.fileCount === 1 ? 'file' : 'files'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{graph.source === 'live' ? `HEAD ${graph.head || 'live'}` : 'RAT architecture'}</span>
          </div>
          <h2 className="mt-0.5 font-editorial text-[20px] font-normal leading-snug tracking-[-0.01em] text-[var(--ink)]">
            {domain.label}
          </h2>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="domain-inspector-refresh"
            onClick={onRefreshGraph}
            title="Refresh architectural dependency scan"
            className="rounded-[6px] border border-[var(--border)] px-2 py-1 text-[11.5px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
          >
            Refresh
          </button>
          <button
            type="button"
            data-testid="domain-inspector-close"
            aria-label="Close domain inspector"
            onClick={onClose}
            className="rounded-[6px] px-2 py-1 text-[16px] leading-none text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] cursor-pointer"
          >
            ×
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {/* Primary Actions: Start task + Opt-in Brief */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="domain-start-task-btn"
            onClick={() => onStartTaskInDomain(domain)}
            className="rounded-[7px] bg-[var(--ink)] px-3 py-1.5 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:opacity-90 cursor-pointer whitespace-nowrap"
          >
            Start task in {domain.label}
          </button>
          <button
            type="button"
            data-testid={`domain-brief-btn-${domain.id}`}
            disabled={briefLoadingId === domain.id}
            onClick={() => onGenerateBrief(briefTarget)}
            className="rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {briefLoadingId === domain.id
              ? 'Summarizing…'
              : briefTarget.brief
                ? 'Refresh brief'
                : 'Generate brief'}
          </button>
        </div>

        {briefTarget.brief && (
          <div
            data-testid={`domain-brief-body-${domain.id}`}
            className="rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]/55 px-3.5 py-2.5 text-[12.5px] leading-relaxed whitespace-pre-line text-[var(--ink)]"
          >
            {briefTarget.brief}
          </div>
        )}

        {/* AST Import Dependencies (Navigate in-place on the SAME unified canvas) */}
        {(deps.imports.length > 0 || deps.usedBy.length > 0) && (
          <section className="space-y-3 border-t border-[var(--border)]/80 pt-4">
            <div className="flex items-baseline justify-between">
              <h3 className="text-[12px] font-medium text-[var(--ink-secondary)]">
                Static AST dependencies
              </h3>
              <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                {deps.imports.length} out · {deps.usedBy.length} in
              </span>
            </div>

            {deps.imports.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-mono text-[10.5px] text-[var(--muted)]">Imports from →</div>
                <div className="flex flex-wrap gap-1.5">
                  {deps.imports.map(({ node, weight }) => (
                    <button
                      key={`imp-${node.id}`}
                      type="button"
                      data-testid={`domain-dep-import-${node.id}`}
                      onClick={() => onSelectDomain(node.id)}
                      className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px] text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      <span>{node.label}</span>
                      <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                        {weight}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {deps.usedBy.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-mono text-[10.5px] text-[var(--muted)]">Used by ←</div>
                <div className="flex flex-wrap gap-1.5">
                  {deps.usedBy.map(({ node, weight }) => (
                    <button
                      key={`used-${node.id}`}
                      type="button"
                      data-testid={`domain-dep-usedby-${node.id}`}
                      onClick={() => onSelectDomain(node.id)}
                      className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg-subtle)]/65 px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--ink-secondary)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <span>{node.label}</span>
                      <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                        {weight}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Active Work Nodes Anchored in this Domain */}
        <section className="space-y-2 border-t border-[var(--border)]/80 pt-4">
          <div className="flex items-baseline justify-between">
            <h3 className="text-[12px] font-medium text-[var(--ink-secondary)]">
              Work in this area
            </h3>
            <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
              {workNodes.length} active{extraTiedChats.length > 0 ? ` · ${extraTiedChats.length} history` : ''}
            </span>
          </div>

          {workNodes.length === 0 && extraTiedChats.length === 0 ? (
            <div className="rounded-[8px] border border-dashed border-[var(--border)] px-3 py-2.5 text-[12px] text-[var(--muted)]">
              No active work branches touch <span className="font-medium text-[var(--ink-secondary)]">{domain.label}</span> right now.
            </div>
          ) : (
            <div className="space-y-1.5">
              {workNodes.map((wn) => (
                <button
                  key={wn.id}
                  type="button"
                  data-testid={`domain-work-node-${wn.id}`}
                  onClick={() => onJumpToWorkNode(wn.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-left transition-colors hover:border-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]/60 cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: statusIndicatorColor(wn.status) }}
                        aria-hidden="true"
                      />
                      <span className="truncate text-[13px] font-medium text-[var(--ink)]">
                        {wn.title}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--muted)]">
                      {wn.status.replace('_', ' ')} · {wn.agent}
                      {wn.files.length > 0 ? ` · ${wn.files.length} file${wn.files.length === 1 ? '' : 's'}` : ''}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">
                    Open →
                  </span>
                </button>
              ))}

              {extraTiedChats.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => onJumpToWorkNode(ch.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-[8px] border border-dashed border-[var(--border)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-left hover:border-[var(--ink-secondary)] cursor-pointer"
                >
                  <span className="truncate text-[12.5px] text-[var(--ink-secondary)]">
                    {ch.title}
                  </span>
                  <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
                    {ch.archived ? 'archived' : ch.status.replace('_', ' ')} →
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Recent Commits */}
        {domain.commits.length > 0 && (
          <section className="space-y-2 border-t border-[var(--border)]/80 pt-4">
            <div className="flex items-baseline justify-between">
              <h3 className="text-[12px] font-medium text-[var(--ink-secondary)]">
                Recent commits
              </h3>
              <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                {domain.commits.length}
              </span>
            </div>
            <div className="divide-y divide-[var(--border)] rounded-[8px] border border-[var(--border)] bg-[var(--bg)]">
              {domain.commits.map((c, idx) => (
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
                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                      {c.when}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Domain Files */}
        {domain.files.length > 0 && (
          <section className="space-y-2 border-t border-[var(--border)]/80 pt-4">
            <div className="flex items-baseline justify-between">
              <h3 className="text-[12px] font-medium text-[var(--ink-secondary)]">
                Key modules
              </h3>
              <span className="font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                {domain.fileCount} total
              </span>
            </div>
            <div className="divide-y divide-[var(--border)]/60 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)]/35">
              {domain.files.slice(0, 18).map((fp) => (
                <div
                  key={fp}
                  className="px-3 py-1.5 font-mono text-[11.5px] text-[var(--ink-secondary)] truncate"
                >
                  {fp}
                </div>
              ))}
              {domain.fileCount > domain.files.length && (
                <div className="px-3 py-1.5 font-mono text-[11px] text-[var(--muted)]">
                  +{domain.fileCount - domain.files.length} more modules in {domain.label}
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}
