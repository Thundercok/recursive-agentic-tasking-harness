import { useMemo, useState, type ReactNode } from 'react';
import type { CapabilityGraphPayload, CapabilityNode } from '../engine/capabilityGraph';
import type { ProjectMapSubsystem } from '../engine/projectMap';
import type { WorkNode } from '../engine/workGraph';

interface AreaCardProps {
  domain: CapabilityNode;
  graph: CapabilityGraphPayload;
  workNodes: readonly WorkNode[];
  subsystemBrief?: ProjectMapSubsystem | null;
  briefLoadingId: string | null;
  /** The side of the graph that leaves the area itself in view. */
  side: 'left' | 'right';
  /** Room to keep free below, for the message box. */
  bottomInset: number;
  onSelectDomain: (domainId: string) => void;
  onJumpToWorkNode: (nodeId: string) => void;
  onGenerateBrief: (subsystem: ProjectMapSubsystem) => void;
  onRefreshGraph: () => void;
  onClose: () => void;
}

/** Shown at once; the rest unfolds. */
const FEW = 5;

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

const HEADING = 'mb-1 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--muted)]';
const ROW =
  '-mx-1.5 flex w-[calc(100%+12px)] items-center gap-2 rounded-[6px] px-1.5 py-1 text-left hover:bg-[var(--bg-hover)] cursor-pointer';
const LINK = 'text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-50 cursor-pointer';

/** A section that shows its first lines, and the rest when asked. */
function Lines({ title, children }: { title: string; children: ReactNode[] }) {
  const [all, setAll] = useState(false);
  if (children.length === 0) return null;
  const more = children.length - FEW;
  return (
    <section className="py-2.5">
      <div className={HEADING}>{title}</div>
      {all ? children : children.slice(0, FEW)}
      {more > 0 && (
        <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={`mt-1 ${LINK}`}>
          {all ? 'Fewer' : `${more} more`}
        </button>
      )}
    </section>
  );
}

/** What there is to know about the picked area, in a card no larger than that. A task for it goes in the message box. */
export function AreaCard({
  domain,
  graph,
  workNodes,
  subsystemBrief,
  briefLoadingId,
  side,
  bottomInset,
  onSelectDomain,
  onJumpToWorkNode,
  onGenerateBrief,
  onRefreshGraph,
  onClose,
}: AreaCardProps) {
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

  const chats = [
    ...workNodes.map((w) => ({ id: w.id, title: w.title, status: w.status as string, note: w.status.replace('_', ' ') })),
    ...extraTiedChats.map((c) => ({
      id: c.id,
      title: c.title,
      status: c.archived ? 'archived' : c.status,
      note: c.archived ? 'archived' : c.status.replace('_', ' '),
    })),
  ];
  const links = [
    { name: 'Uses', to: deps.imports },
    { name: 'Used by', to: deps.usedBy },
  ].filter((l) => l.to.length > 0);

  return (
    <aside
      aria-label={`Area ${domain.label}`}
      data-testid="area-card"
      onPointerDown={(e) => e.stopPropagation()}
      style={{ maxHeight: `calc(100vh - ${bottomInset + 84}px)` }}
      className={`fixed inset-x-3 top-16 z-30 flex flex-col divide-y divide-[var(--border)]/70 overflow-y-auto rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-[12px] text-[var(--ink)] shadow-[0_6px_22px_rgba(20,20,19,0.08)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:w-[300px] ${
        side === 'left' ? 'sm:right-auto sm:left-4 md:left-[236px]' : 'sm:right-4 sm:left-auto'
      }`}
    >
      <div className="flex items-baseline justify-between gap-3 pb-2.5">
        <h2 className="min-w-0 truncate text-[13.5px] font-medium">{domain.label}</h2>
        <div className="flex shrink-0 items-baseline gap-2.5 text-[var(--muted)]">
          <span className="font-mono text-[10.5px] tabular-nums">
            {domain.fileCount} file{domain.fileCount === 1 ? '' : 's'}
          </span>
          <button
            type="button"
            data-testid="area-card-close"
            aria-label="Close area"
            onClick={onClose}
            className="text-[14px] leading-none hover:text-[var(--ink)] cursor-pointer"
          >
            ×
          </button>
        </div>
      </div>

      {briefTarget.brief && (
        <p data-testid={`domain-brief-body-${domain.id}`} className="py-2.5 leading-relaxed whitespace-pre-line text-[var(--ink-secondary)]">
          {briefTarget.brief}
        </p>
      )}

      <Lines title="Chats">
        {chats.map((c) => (
          <button key={c.id} type="button" data-testid={`area-chat-${c.id}`} onClick={() => onJumpToWorkNode(c.id)} className={ROW}>
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: statusIndicatorColor(c.status) }}
            />
            <span className="min-w-0 flex-1 truncate">{c.title}</span>
            <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">{c.note}</span>
          </button>
        ))}
      </Lines>

      {links.map((l) => (
        <section key={l.name} className="py-2.5">
          <div className={HEADING}>{l.name}</div>
          <div className="-mx-1.5 flex flex-wrap">
            {l.to.map(({ node, weight }) => (
              <button
                key={node.id}
                type="button"
                data-testid={`area-link-${node.id}`}
                onClick={() => onSelectDomain(node.id)}
                className="rounded-[6px] px-1.5 py-0.5 text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
              >
                {node.label} <span className="font-mono text-[10px] tabular-nums text-[var(--muted)]">{weight}</span>
              </button>
            ))}
          </div>
        </section>
      ))}

      <Lines title="Commits">
        {domain.commits.map((c, i) => (
          <div key={`${c.hash}-${i}`} className="flex items-baseline gap-2 py-0.5" title={`${c.hash} ${c.subject}`}>
            <span className="min-w-0 flex-1 truncate text-[var(--ink-secondary)]">{c.subject}</span>
            {c.when && <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">{c.when}</span>}
          </div>
        ))}
      </Lines>

      <Lines title="Files">
        {domain.files.map((f) => (
          <div key={f} title={f} className="truncate py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
            {f}
          </div>
        ))}
      </Lines>

      <div className="flex gap-3.5 pt-2.5">
        <button
          type="button"
          data-testid={`domain-brief-btn-${domain.id}`}
          disabled={briefLoadingId === domain.id}
          onClick={() => onGenerateBrief(briefTarget)}
          className={LINK}
        >
          {briefLoadingId === domain.id ? 'Summarizing…' : briefTarget.brief ? 'Summarize again' : 'Summarize'}
        </button>
        <button type="button" data-testid="area-card-refresh" title="Read the folder again" onClick={onRefreshGraph} className={LINK}>
          Refresh
        </button>
      </div>
    </aside>
  );
}
