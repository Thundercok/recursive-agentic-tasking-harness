import {
  CHAT_ROLE_LABELS,
  formatMinutesAgoShort,
  getRepoTone,
  type ChatNode,
  type FocusBoardColumns,
} from '../engine/chatRelationGraph';

export interface ChatFocusBoardProps {
  columns: FocusBoardColumns;
  nodeById: ReadonlyMap<string, ChatNode>;
  selectedChatId: string | null;
  onSelectChat: (chatId: string) => void;
  onFoldBack: (chat: ChatNode) => void;
  onGraduate: (chat: ChatNode) => void;
  onToggleQuarantine: (chat: ChatNode) => void;
}

const COLUMNS: Array<{
  key: keyof FocusBoardColumns;
  title: string;
  subtitle: string;
}> = [
  {
    key: 'anchors',
    title: 'Chat 0 · Anchors',
    subtitle: 'Main missions & graduated projects',
  },
  {
    key: 'serving',
    title: 'Serving Chat 0',
    subtitle: 'Helpers, handoffs & A/B tracks',
  },
  {
    key: 'spinoffs',
    title: 'Diverged · Spin-Offs',
    subtitle: '65%+ drift — outgrowing Chat 0',
  },
  {
    key: 'margin',
    title: 'Quiet Margin',
    subtitle: 'Tangents & superseded dead ends',
  },
];

export function ChatFocusBoard({
  columns,
  nodeById,
  selectedChatId,
  onSelectChat,
  onFoldBack,
  onGraduate,
  onToggleQuarantine,
}: ChatFocusBoardProps) {
  return (
    <div className="h-full w-full overflow-y-auto bg-[var(--bg)] px-6 py-5">
      <div className="grid grid-cols-1 gap-8 md:grid-cols-2 xl:grid-cols-4 xl:gap-0">
        {COLUMNS.map((col, colIdx) => {
          const items = columns[col.key];
          return (
            <section
              key={col.key}
              className={`flex flex-col ${
                colIdx > 0 ? 'xl:border-l xl:border-[var(--border)] xl:pl-6' : ''
              } ${colIdx < COLUMNS.length - 1 ? 'xl:pr-6' : ''}`}
            >
              <div className="mb-3 flex items-baseline justify-between border-b border-[var(--border)] pb-2.5">
                <div>
                  <h2 className="font-editorial text-base font-medium text-[var(--ink)]">
                    {col.title}
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--muted)]">{col.subtitle}</p>
                </div>
                <span className="font-mono text-xs tabular-nums text-[var(--muted)]">
                  {items.length}
                </span>
              </div>

              {items.length === 0 ? (
                <p className="py-6 text-xs text-[var(--muted)]">Empty</p>
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {items.map((chat) => {
                    const isSelected = selectedChatId === chat.id;
                    const anchor = nodeById.get(chat.anchorId);
                    const tone = getRepoTone(chat.repoId);
                    return (
                      <article
                        key={chat.id}
                        onClick={() => onSelectChat(chat.id)}
                        className={`cursor-pointer py-3.5 px-2.5 -mx-2.5 rounded-md transition-colors ${
                          isSelected
                            ? 'bg-[var(--bg-subtle)]'
                            : 'hover:bg-[var(--bg-hover)]/55'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--muted)]">
                          <span className="truncate" style={{ color: tone.ink }}>
                            {chat.repoId}
                          </span>
                          <span>
                            {chat.role === 'anchor'
                              ? formatMinutesAgoShort(chat.lastActiveMinutesAgo)
                              : `${chat.driftScore}% drift`}
                          </span>
                        </div>

                        <h3 className="mt-1 text-[13.5px] font-medium leading-snug text-[var(--ink)]">
                          {chat.title}
                        </h3>

                        <div className="mt-1 truncate text-xs text-[var(--muted)]">
                          {chat.role === 'anchor'
                            ? CHAT_ROLE_LABELS.anchor
                            : anchor
                              ? `Chat 0: ${anchor.title}`
                              : CHAT_ROLE_LABELS[chat.role]}
                        </div>

                        {chat.role !== 'anchor' && (
                          <div className="mt-2 flex items-center gap-3 text-xs">
                            {col.key === 'serving' && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onFoldBack(chat);
                                }}
                                className="text-[var(--accent)] hover:underline whitespace-nowrap shrink-0"
                              >
                                Fold back
                              </button>
                            )}
                            {col.key === 'spinoffs' && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onGraduate(chat);
                                }}
                                className="text-[var(--accent)] hover:underline whitespace-nowrap shrink-0"
                              >
                                Graduate project
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleQuarantine(chat);
                              }}
                              className="text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                            >
                              {chat.quarantined ? 'Restore' : 'Park'}
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
