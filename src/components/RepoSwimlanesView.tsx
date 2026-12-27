import { useMemo, useState } from 'react';
import {
  CHAT_ROLE_LABELS,
  formatMinutesAgoShort,
  getRepoTone,
  type ChatNode,
  type ChatRelationEdge,
} from '../engine/chatRelationGraph';

export interface RepoSwimlanesViewProps {
  nodes: readonly ChatNode[];
  edges: readonly ChatRelationEdge[];
  nodeById: ReadonlyMap<string, ChatNode>;
  selectedChatId: string | null;
  onSelectChat: (chatId: string) => void;
  onInjectHandoffNote: (targetChat: ChatNode, handoffNote: string, edgeId: string) => void;
}

export function RepoSwimlanesView({
  nodes,
  edges,
  nodeById,
  selectedChatId,
  onSelectChat,
  onInjectHandoffNote,
}: RepoSwimlanesViewProps) {
  const [hoveredAnchorId, setHoveredAnchorId] = useState<string | null>(null);
  const selectedAnchorId = selectedChatId
    ? nodeById.get(selectedChatId)?.anchorId ?? null
    : null;
  const activeAnchorId = hoveredAnchorId ?? selectedAnchorId;

  const repoGroups = useMemo(() => {
    const map = new Map<string, ChatNode[]>();
    for (const n of nodes) {
      const list = map.get(n.repoId) ?? [];
      list.push(n);
      map.set(n.repoId, list);
    }
    return Array.from(map.entries())
      .map(([repoId, chats]) => ({
        repoId,
        chats: chats.sort((a, b) => a.lastActiveMinutesAgo - b.lastActiveMinutesAgo),
      }))
      .sort((a, b) => b.chats.length - a.chats.length || a.repoId.localeCompare(b.repoId));
  }, [nodes]);

  const handoffsByRepo = useMemo(() => {
    const map = new Map<string, ChatRelationEdge[]>();
    for (const e of edges) {
      if (e.kind !== 'file_handoff_24h') continue;
      const to = nodeById.get(e.toId);
      if (!to) continue;
      const list = map.get(to.repoId) ?? [];
      list.push(e);
      map.set(to.repoId, list);
    }
    return map;
  }, [edges, nodeById]);

  if (repoGroups.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-[var(--muted)]">
        No chats match the current filter.
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-y-auto bg-[var(--bg)] px-6 py-5">
      <p className="mb-4 text-xs text-[var(--muted)]">
        Chats grouped by repository at full reading scale. Hover or select any chat to highlight its Chat 0 relatives across other repos.
      </p>

      <div className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
        {repoGroups.map(({ repoId, chats }) => {
          const tone = getRepoTone(repoId);
          const repoHandoffs = handoffsByRepo.get(repoId) ?? [];

          return (
            <section key={repoId} className="py-5">
              {/* Repo Band Header */}
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2.5">
                  <h2
                    className="font-mono text-sm font-semibold"
                    style={{ color: tone.ink }}
                  >
                    {repoId}
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-[var(--muted)]">
                    {chats.length} chat{chats.length === 1 ? '' : 's'}
                  </span>
                </div>

                {/* Single crisp 24h file contact inline callout if present in this repo */}
                {repoHandoffs.length > 0 && (() => {
                  const first = repoHandoffs[0];
                  const later = nodeById.get(first.toId);
                  return (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono text-[var(--warning)]">
                        24h shared edit: {(first.sharedFiles ?? []).slice(0, 2).join(', ')}
                      </span>
                      {first.handoffNote && later && (
                        <button
                          type="button"
                          onClick={() =>
                            onInjectHandoffNote(later, first.handoffNote!, first.id)
                          }
                          className="text-[var(--accent)] hover:underline whitespace-nowrap shrink-0"
                        >
                          Inject 1-line handoff note
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Crisp Full-Scale Horizontal Card Grid */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {chats.map((chat) => {
                  const isSelected = selectedChatId === chat.id;
                  const isAnchor = chat.role === 'anchor';
                  const isMargin = chat.driftBand === 'margin' || chat.quarantined;
                  const anchor = nodeById.get(chat.anchorId);
                  const dimmed =
                    activeAnchorId !== null && chat.anchorId !== activeAnchorId;

                  return (
                    <button
                      key={chat.id}
                      type="button"
                      onMouseEnter={() => setHoveredAnchorId(chat.anchorId)}
                      onMouseLeave={() => setHoveredAnchorId(null)}
                      onClick={() => onSelectChat(chat.id)}
                      style={{
                        opacity: dimmed ? 0.34 : isMargin && !isSelected ? 0.68 : 1,
                      }}
                      className={`flex flex-col rounded-lg border p-3.5 text-left transition-all ${
                        isSelected
                          ? 'border-[var(--ink)] bg-[var(--bg)] ring-1 ring-[var(--ink)]'
                          : isMargin
                            ? 'border-[var(--border)] bg-[var(--bg-subtle)] hover:border-[var(--ink-secondary)]'
                            : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--ink-secondary)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--muted)]">
                        <span
                          className={
                            isAnchor
                              ? 'font-medium text-[var(--ink)]'
                              : chat.driftScore >= 65
                                ? 'text-[var(--accent)]'
                                : ''
                          }
                        >
                          {CHAT_ROLE_LABELS[chat.role]}
                        </span>
                        <span>
                          {isAnchor
                            ? formatMinutesAgoShort(chat.lastActiveMinutesAgo)
                            : `${chat.driftScore}% drift`}
                        </span>
                      </div>

                      <div
                        className={`mt-1.5 leading-snug text-[var(--ink)] line-clamp-2 ${
                          isAnchor
                            ? 'font-editorial text-[15px] font-medium'
                            : 'text-[13.5px] font-medium'
                        }`}
                      >
                        {chat.title}
                      </div>

                      <div className="mt-2 truncate text-[11.5px] text-[var(--muted)]">
                        {isAnchor
                          ? `${chat.touchedFiles.length} file${chat.touchedFiles.length === 1 ? '' : 's'} touched`
                          : anchor
                            ? `Chat 0: ${anchor.title}`
                            : formatMinutesAgoShort(chat.lastActiveMinutesAgo)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
