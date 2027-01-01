import type { HTMLAttributes, MouseEvent } from 'react';
import { type ChatMark, type TreeItem, type TreeRow } from '../engine/chatTree';
import { type WorkNode } from '../engine/workGraph';

const MARK_WORDS: Record<Exclude<ChatMark, ''>, string> = {
  waiting: 'Waits for you',
  running: 'Running',
  failed: 'Failed',
};

function Mark({ mark }: { mark: ChatMark }) {
  if (!mark) return null;
  const look =
    mark === 'running'
      ? 'h-2.5 w-2.5 border-[1.5px] border-[var(--ink)] border-r-transparent motion-safe:animate-spin'
      : `h-1.5 w-1.5 ${mark === 'waiting' ? 'bg-[var(--accent)]' : 'bg-[var(--danger)]'}`;
  return (
    <span role="img" aria-label={MARK_WORDS[mark]} title={MARK_WORDS[mark]} data-mark={mark} className={`ml-1.5 shrink-0 rounded-full ${look}`} />
  );
}

/** One tree of chats. Every row is a chat: its name opens it, the arrow before it shows what is inside. */
export function ChatTree({
  rows,
  openKey,
  faded,
  onOpen,
  onToggle,
  onShowAll,
  onNewChat,
  onMenu,
  hoverProps,
}: {
  rows: readonly TreeRow[];
  openKey: string | null;
  /** Rows of projects the user hid, shown for a moment. */
  faded: (item: TreeItem) => boolean;
  onOpen: (item: TreeItem) => void;
  onToggle: (item: TreeItem) => void;
  onShowAll: (item: TreeItem) => void;
  /** Without it no row can start another chat. */
  onNewChat?: (item: TreeItem) => void;
  onMenu: (e: MouseEvent, item: TreeItem) => void;
  hoverProps: (node: WorkNode) => HTMLAttributes<HTMLElement>;
}) {
  return (
    <ul data-testid="chat-tree" className="space-y-px">
      {rows.map(({ item, depth, open, mark, more }) => {
        const indent = { paddingLeft: depth * 12 };
        if (more) {
          return (
            <li key={`${item.key}:more`} style={indent}>
              <button
                type="button"
                onClick={() => onShowAll(item)}
                className="flex w-full items-center gap-1.5 rounded-[6px] py-1 pl-5 pr-2 text-left text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <span className="flex-1">Show {more} more</span>
                <Mark mark={mark} />
              </button>
            </li>
          );
        }
        const isOpenChat = item.key === openKey;
        return (
          <li
            key={item.key}
            style={indent}
            onContextMenu={(e) => onMenu(e, item)}
            className={`group flex items-center rounded-[6px] pr-2 text-[12.5px] transition-colors ${
              isOpenChat
                ? 'bg-[var(--bg-hover)] font-medium text-[var(--ink)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]/60 hover:text-[var(--ink)]'
            } ${faded(item) ? 'opacity-65' : ''}`}
          >
            {item.inside.length > 0 ? (
              <button
                type="button"
                aria-expanded={open}
                aria-label={`${open ? 'Fold' : 'Unfold'} ${item.label}`}
                onClick={() => onToggle(item)}
                className="flex h-6 w-5 shrink-0 items-center justify-center text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                {open ? '▾' : '▸'}
              </button>
            ) : (
              <span className="w-5 shrink-0" />
            )}
            <button
              type="button"
              title={item.label}
              aria-current={isOpenChat || undefined}
              data-testid={item.kind === 'chat' ? `rail-chat-${item.node?.id}` : `rail-repo-${item.repoId}`}
              onClick={() => onOpen(item)}
              {...(item.node && !item.pastKey ? hoverProps(item.node) : {})}
              className="min-w-0 flex-1 truncate py-1.5 text-left cursor-pointer"
            >
              {item.label}
            </button>
            {onNewChat && item.kind === 'project' && (
              <button
                type="button"
                aria-label={`New chat in ${item.label}`}
                title="New chat"
                onClick={() => onNewChat(item)}
                className="ml-1 inline-flex items-center justify-center h-7 w-7 shrink-0 rounded text-[12.5px] leading-none text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
              >
                +
              </button>
            )}
            <Mark mark={mark} />
          </li>
        );
      })}
    </ul>
  );
}
