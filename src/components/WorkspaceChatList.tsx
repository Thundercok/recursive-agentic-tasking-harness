import { memo, useMemo } from 'react';
import { formatShortAge, type WorkNode, type WorkNodeStatus } from '../engine/workGraph';
import { DeskEmpty } from './deskUi';

interface WorkspaceChatListProps {
  project: string;
  dockHeight: number;
  nodes: readonly WorkNode[];
  selectedId: string | null;
  waitingOrderIds: readonly string[];
  onOpenChat: (nodeId: string) => void;
}

const STATUS: Record<WorkNodeStatus, { label: string; color: string }> = {
  needs_you: { label: 'Needs you', color: 'var(--warning)' },
  running: { label: 'Running', color: 'var(--accent)' },
  queued: { label: 'Queued', color: 'var(--muted)' },
  red: { label: 'Failed', color: 'var(--danger)' },
  done: { label: 'Done', color: 'var(--ok)' },
  proven: { label: 'Tests confirm it', color: 'var(--ok)' },
  pinned: { label: 'Pinned', color: 'var(--ink-secondary)' },
};

function parentTitle(node: WorkNode, byId: Map<string, WorkNode>): string | null {
  if (!node.openedBy) return null;
  return byId.get(node.openedBy)?.title ?? null;
}

function ChatRow({
  node,
  selected,
  waitingPosition,
  waitingTotal,
  fromTitle,
  nested,
  onOpen,
}: {
  node: WorkNode;
  selected: boolean;
  waitingPosition?: number;
  waitingTotal: number;
  fromTitle: string | null;
  nested: boolean;
  onOpen: () => void;
}) {
  const status = STATUS[node.status] ?? STATUS.pinned;
  const context = node.needsYouQuestion || node.summary || node.rawInput || 'No summary yet.';
  return (
    <button
      type="button"
      data-testid={`workspace-list-chat-${node.id}`}
      aria-current={selected ? 'true' : undefined}
      onClick={onOpen}
      className={`group flex w-full items-start gap-3 rounded-[10px] border px-3.5 py-3 text-left transition-colors cursor-pointer ${nested ? 'ml-5 w-[calc(100%-1.25rem)]' : ''} ${selected ? 'border-[var(--accent)]/50 bg-[var(--bg-hover)]' : 'border-[var(--border)]/75 bg-[var(--bg)] hover:border-[var(--ink-secondary)]/45 hover:bg-[var(--bg-subtle)]'}`}
    >
      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: status.color }} aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--ink)]">{node.title}</span>
          <span className="shrink-0 font-mono text-[10px] font-medium uppercase tracking-wide" style={{ color: status.color }}>
            {status.label}{waitingPosition ? ` · ${waitingPosition}/${waitingTotal}` : ''}
          </span>
        </span>
        {fromTitle && (
          <span className="mt-0.5 block truncate text-[11px] text-[var(--muted)]">Smaller chat of {fromTitle}</span>
        )}
        <span className={`mt-1 line-clamp-2 [overflow-wrap:anywhere] text-[12px] leading-relaxed ${node.status === 'needs_you' ? 'text-[var(--ink)]' : 'text-[var(--muted)]'}`}>
          {context}
        </span>
        <span className="mt-1.5 block font-mono text-[10px] text-[var(--muted)]">
          {node.status === 'needs_you' ? 'Open to answer' : formatShortAge(node.updatedMinutesAgo)}
        </span>
      </span>
      <span className="mt-0.5 shrink-0 text-[var(--muted)] group-hover:text-[var(--ink)]" aria-hidden="true">›</span>
    </button>
  );
}

function nestInSection(items: readonly WorkNode[]): Array<{ node: WorkNode; nested: boolean }> {
  const ids = new Set(items.map((n) => n.id));
  const children = new Map<string, WorkNode[]>();
  const roots: WorkNode[] = [];
  for (const node of items) {
    if (node.openedBy && ids.has(node.openedBy)) {
      const list = children.get(node.openedBy) ?? [];
      list.push(node);
      children.set(node.openedBy, list);
    } else {
      roots.push(node);
    }
  }
  const rows: Array<{ node: WorkNode; nested: boolean }> = [];
  for (const root of roots) {
    rows.push({ node: root, nested: false });
    for (const child of children.get(root.id) ?? []) {
      rows.push({ node: child, nested: true });
    }
  }
  return rows;
}

export const WorkspaceChatList = memo(function WorkspaceChatList({ dockHeight, project, nodes, selectedId, waitingOrderIds, onOpenChat }: WorkspaceChatListProps) {
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const groups = useMemo(() => {
    const projectWaiting = new Set(nodes.filter((n) => n.status === 'needs_you').map((n) => n.id));
    const waitingRank = new Map(waitingOrderIds.filter((id) => projectWaiting.has(id)).map((id, index) => [id, index]));
    const ordered = [...nodes].sort((a, b) => a.updatedMinutesAgo - b.updatedMinutesAgo);
    const rank = (n: WorkNode) => waitingRank.get(n.id) ?? Number.MAX_SAFE_INTEGER;
    return {
      waitingRank,
      needsYou: ordered.filter((n) => n.status === 'needs_you').sort((a, b) => rank(a) - rank(b)),
      failed: ordered.filter((n) => n.status === 'red'),
      active: ordered.filter((n) => n.status === 'running' || n.status === 'queued'),
      recent: ordered.filter((n) => n.status === 'done' || n.status === 'proven' || n.status === 'pinned'),
    };
  }, [nodes, waitingOrderIds]);

  const section = (label: string, items: readonly WorkNode[], empty?: string) => (
    <section className="space-y-2" aria-label={label}>
      <div className="flex items-center justify-between px-1">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.09em] text-[var(--muted)]">{label}</h3>
        <span className="font-mono text-[10px] tabular-nums text-[var(--muted)]">{items.length}</span>
      </div>
      {nestInSection(items).map(({ node, nested }) => {
        const rank = groups.waitingRank.get(node.id);
        return (
          <ChatRow
            key={node.id}
            node={node}
            selected={selectedId === node.id}
            waitingPosition={rank === undefined ? undefined : rank + 1}
            waitingTotal={groups.needsYou.length}
            fromTitle={parentTitle(node, byId)}
            nested={nested}
            onOpen={() => onOpenChat(node.id)}
          />
        );
      })}
      {!items.length && empty && <p className="px-1 py-2 text-[12px] text-[var(--muted)]">{empty}</p>}
    </section>
  );

  const inbox = project === 'Inbox';

  return (
    <div data-testid="workspace-chat-list" style={{ paddingBottom: dockHeight + 72, scrollPaddingBottom: dockHeight + 72 }} className="absolute inset-0 z-10 overflow-y-auto px-4 pt-16 sm:px-6">
      <div className="mx-auto w-full max-w-[760px] space-y-6">
        <header className="border-b border-[var(--border)]/75 pb-4">
          <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-[var(--muted)]">{inbox ? 'Inbox' : 'Project'}</p>
          <h1 className="mt-1 text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]">{project}</h1>
          <p className="mt-1 text-[12px] text-[var(--muted)]">
            {inbox ? 'Open a note or task to read it or continue the work.' : 'Open a chat to read its conversation or continue the work.'}
          </p>
        </header>
        {nodes.length === 0 ? (
          <DeskEmpty title={inbox ? 'Inbox is empty' : `No chats in ${project} yet`}>
            Describe a task below to start one.
          </DeskEmpty>
        ) : (
          <>
            {groups.needsYou.length > 0 && section('Needs you', groups.needsYou)}
            {groups.failed.length > 0 && section('Failed', groups.failed)}
            {section('In progress', groups.active, 'Nothing running right now.')}
            {section('Recent', groups.recent, 'No recent chats yet.')}
          </>
        )}
      </div>
    </div>
  );
});
