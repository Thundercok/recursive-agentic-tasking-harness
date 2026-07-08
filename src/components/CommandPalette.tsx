import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Cpu,
  Folder,
  MessageSquare,
  Puzzle,
  Search,
  Swords,
  Terminal,
  X,
} from 'lucide-react';
import {
  buildPaletteItems,
  filterPaletteItems,
  type BuildPaletteInput,
  type PaletteGroup,
  type PaletteItem,
  type PaletteScope,
} from '../engine/commandPalette';

interface CommandPaletteProps extends BuildPaletteInput {
  open: boolean;
  initialScope: PaletteScope;
  onClose: () => void;
  onExecute: (item: PaletteItem) => void;
}

const SCOPE_TABS: Array<{ id: PaletteScope; label: string; hint?: string }> = [
  { id: 'all', label: 'All' },
  { id: 'projects', label: 'Projects', hint: '⌘P' },
  { id: 'threads', label: 'Threads', hint: '⌘O' },
  { id: 'lanes', label: 'Lanes' },
  { id: 'actions', label: 'Actions' },
];

const GROUP_ORDER: PaletteGroup[] = ['Actions', 'Tools', 'Agent Lanes', 'Threads', 'Projects', 'Drawers'];

function GroupIcon({ group, id }: { group: PaletteGroup; id: string }) {
  if (id === 'act-toggle-race') return <Swords className="h-3.5 w-3.5 text-[var(--accent)]" />;
  if (id === 'drawer-debug-terminal') return <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />;
  if (group === 'Tools') return <Puzzle className="h-3.5 w-3.5 text-[var(--accent)]" />;
  if (group === 'Agent Lanes') return <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />;
  if (group === 'Projects') return <Folder className="h-3.5 w-3.5 text-[var(--accent)]" />;
  if (group === 'Threads') return <MessageSquare className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />;
  if (group === 'Drawers') return <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />;
  return <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />;
}

export function CommandPalette({
  open,
  initialScope,
  onClose,
  onExecute,
  ...buildInput
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<PaletteScope>(initialScope);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setScope(initialScope);
    setQuery('');
    setSelectedIdx(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 15);
    return () => window.clearTimeout(id);
  }, [open, initialScope]);

  const allItems = useMemo(
    () => buildPaletteItems(buildInput),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      buildInput.projects,
      buildInput.activeProjectId,
      buildInput.conversations,
      buildInput.activeConversationId,
      buildInput.pinnedLane,
      buildInput.status,
      buildInput.raceMode,
      buildInput.raceLanes,
      buildInput.sheetOpen,
      buildInput.postureMode,
      buildInput.theme,
      buildInput.docCount,
      buildInput.noteCount,
      buildInput.enabledTools,
      buildInput.debugTerminalEnabled,
    ]
  );

  const filtered = useMemo(
    () => filterPaletteItems(allItems, query, scope),
    [allItems, query, scope]
  );

  // Preserve visual grouping order when query is empty; keep ranked order when searching
  const orderedItems = useMemo(() => {
    if (query.trim()) return filtered;
    const byGroup = new Map<PaletteGroup, PaletteItem[]>();
    for (const item of filtered) {
      const arr = byGroup.get(item.group) ?? [];
      arr.push(item);
      byGroup.set(item.group, arr);
    }
    const out: PaletteItem[] = [];
    for (const g of GROUP_ORDER) {
      const arr = byGroup.get(g);
      if (arr) out.push(...arr);
    }
    return out;
  }, [filtered, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, scope]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx, open]);

  if (!open) return null;

  const clampedIdx = orderedItems.length > 0 ? Math.min(selectedIdx, orderedItems.length - 1) : -1;

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (orderedItems.length > 0) {
        setSelectedIdx((i) => (i + 1) % orderedItems.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (orderedItems.length > 0) {
        setSelectedIdx((i) => (i - 1 + orderedItems.length) % orderedItems.length);
      }
      return;
    }
    if (e.key === 'Enter' && clampedIdx >= 0 && orderedItems[clampedIdx]) {
      e.preventDefault();
      onExecute(orderedItems[clampedIdx]);
      onClose();
    }
  }

  let lastGroup: PaletteGroup | null = null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      data-testid="command-palette"
      onKeyDown={handleKeyDown}
      className="agent-p-backdrop-fade fixed inset-0 z-50 flex items-start justify-center bg-[rgba(34,27,20,0.32)] px-3 pt-[10vh] backdrop-blur-[2px] sm:px-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="agent-p-sheet agent-p-palette-pop flex w-full max-w-[600px] flex-col overflow-hidden">
        {/* Top search input */}
        <div className="flex items-center gap-2.5 border-b border-[var(--hairline)] px-4 py-3 sm:px-5">
          <Search className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to project, thread, agent lane, or action…"
            aria-label="Search commands, projects, threads, and lanes"
            data-testid="command-palette-input"
            className="w-full bg-transparent text-[14.5px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
          >
            esc
          </button>
        </div>

        {/* Scope filter strip */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--hairline)] px-4 py-2 sm:px-5">
          {SCOPE_TABS.map((tab) => {
            const active = scope === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`palette-scope-${tab.id}`}
                onClick={() => {
                  setScope(tab.id);
                  inputRef.current?.focus();
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[12px] transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[var(--accent)] font-medium text-[var(--accent-fg)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)]'
                }`}
              >
                <span>{tab.label}</span>
                {tab.hint && (
                  <span
                    className={`font-mono-tabular text-[10px] ${
                      active ? 'opacity-80' : 'text-[var(--muted)]'
                    }`}
                  >
                    {tab.hint}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Fuzzy results */}
        <div
          ref={listRef}
          role="listbox"
          aria-label="Command palette results"
          className="max-h-[52vh] overflow-y-auto px-2.5 py-2 sm:px-3"
        >
          {orderedItems.length === 0 ? (
            <div className="px-4 py-8 text-center">
              <p className="font-hand text-[19px] text-[var(--ink)]">
                No matching commands or threads
              </p>
              <p className="mt-1 text-[12.5px] text-[var(--muted)]">
                Try another keyword or switch scope above.
              </p>
            </div>
          ) : (
            orderedItems.map((item, idx) => {
              const showHeader = !query.trim() && item.group !== lastGroup;
              lastGroup = item.group;
              const selected = idx === clampedIdx;

              return (
                <div key={item.id}>
                  {showHeader && (
                    <div className="px-2.5 pt-2.5 pb-1 font-hand text-[14.5px] text-[var(--muted)] first:pt-1">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-selected={selected ? 'true' : 'false'}
                    data-testid={`palette-item-${item.id}`}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => {
                      onExecute(item);
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-2 text-left transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--accent-subtle)] text-[var(--ink)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)]/70'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--sticker)]">
                        <GroupIcon group={item.group} id={item.id} />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13.5px] font-medium text-[var(--ink)]">
                            {item.title}
                          </span>
                          {item.active && (
                            <Check
                              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                              aria-label="Active"
                            />
                          )}
                        </div>
                        {item.subtitle && (
                          <p className="truncate text-[11.5px] text-[var(--muted)]">
                            {item.subtitle}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 font-mono-tabular text-[11px]">
                      {item.badge && (
                        <span className="text-[var(--ink-secondary)]">{item.badge}</span>
                      )}
                      {item.shortcut && (
                        <kbd className="rounded-full border border-[var(--border-ink)] bg-[var(--sticker)] px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)]">
                          {item.shortcut}
                        </kbd>
                      )}
                    </div>
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Calm keyboard footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hairline)] bg-[var(--bg-elevated)]/45 px-4 py-2 font-mono-tabular text-[10.5px] text-[var(--muted)] sm:px-5">
          <span>↑↓ navigate · ↵ run · esc close</span>
          <span>⌘K palette · ⌘P projects · ⌘O threads · ⌘/ shortcuts</span>
        </div>
      </div>
    </div>
  );
}
