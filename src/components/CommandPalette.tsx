import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Cpu,
  FlaskConical,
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
  paletteKeyIntent,
  type BuildPaletteInput,
  type PaletteGroup,
  type PaletteItem,
  type PaletteScope,
} from '../engine/commandPalette';
import { formatShortcutLabel, onApplePlatform } from '../engine/keyboardShortcuts';
const keyLabel = (s: string) => formatShortcutLabel(s, onApplePlatform());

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

/** DOM id for a result row, so the search box can point at the highlighted one. */
function paletteOptionId(itemId: string): string {
  return `palette-option-${itemId.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

function GroupIcon({ group, id }: { group: PaletteGroup; id: string }) {
  if (id === 'act-toggle-race') return <Swords className="h-3.5 w-3.5 text-[var(--accent)]" />;
  if (id === 'act-toggle-stub-mode') return <FlaskConical className="h-3.5 w-3.5 text-[var(--accent)]" />;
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
      buildInput.stubMode,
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
    const intent = paletteKeyIntent({
      key: e.key,
      isComposing: e.nativeEvent.isComposing,
      keyCode: e.keyCode,
    });
    if (intent === 'close') {
      e.preventDefault();
      onClose();
      return;
    }
    if (intent === 'next') {
      e.preventDefault();
      if (orderedItems.length > 0) {
        setSelectedIdx((i) => (i + 1) % orderedItems.length);
      }
      return;
    }
    if (intent === 'prev') {
      e.preventDefault();
      if (orderedItems.length > 0) {
        setSelectedIdx((i) => (i - 1 + orderedItems.length) % orderedItems.length);
      }
      return;
    }
    if (intent === 'run' && clampedIdx >= 0 && orderedItems[clampedIdx]) {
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
      className="rat-backdrop-fade fixed inset-0 z-50 flex items-start justify-center bg-[rgba(11,18,21,0.42)] px-3 pt-[10vh] backdrop-blur-[2px] sm:px-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="rat-sheet rat-palette-pop relative flex w-full max-w-[608px] flex-col overflow-hidden">
        <div className="owca-brushed-bar flex items-center gap-2.5 px-5 py-3">
          <div className="owca-recessed-slot flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5">
            <Search className="h-4 w-4 shrink-0 text-[#5eead4]" aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Jump to project, thread, agent lane, or action…"
              aria-label="Search commands, projects, threads, and lanes"
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls="command-palette-results"
              aria-activedescendant={
                clampedIdx >= 0 && orderedItems[clampedIdx]
                  ? paletteOptionId(orderedItems[clampedIdx].id)
                  : undefined
              }
              data-testid="command-palette-input"
              className="w-full bg-transparent text-[14px] text-[#e6fffc] placeholder:text-[#96d8d4] outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="rounded-md p-0.5 text-[#96d8d4] hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="rat-sticker-btn h-7 px-2.5 font-mono-tabular text-[10.5px]"
          >
            esc
          </button>
        </div>

        {/* Scope filter rocker strip */}
        <div className="owca-seam-b flex items-center gap-1 overflow-x-auto bg-[var(--bg-elevated)]/65 px-4 py-2 sm:px-5">
          <div className="owca-rocker-track inline-flex items-center gap-0.5">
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
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-[11.5px] font-semibold transition-all whitespace-nowrap cursor-pointer ${
                    active
                      ? 'owca-rocker-thumb text-[var(--ink)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.hint && (
                    <span
                      className={`font-mono-tabular text-[10px] ${
                        active ? 'text-[var(--accent)]' : 'text-[var(--muted)]'
                      }`}
                    >
                      {keyLabel(tab.hint)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Fuzzy results */}
        <div
          ref={listRef}
          id="command-palette-results"
          role="listbox"
          aria-label="Command palette results"
          className="max-h-[52vh] overflow-y-auto px-2.5 py-2 sm:px-3"
        >
          {orderedItems.length === 0 ? (
            <div className="px-4 py-8 text-center">
              <p className="font-display text-[15px] font-semibold text-[var(--ink)]">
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
                    <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)] first:pt-1">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    id={paletteOptionId(item.id)}
                    role="option"
                    aria-selected={selected}
                    data-selected={selected ? 'true' : 'false'}
                    data-testid={`palette-item-${item.id}`}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => {
                      onExecute(item);
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--accent-subtle)] text-[var(--ink)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-elevated)]/70'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--sticker)]">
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
                        <kbd className="rat-shortcut-keycap font-mono-tabular">
                          {keyLabel(item.shortcut)}
                        </kbd>
                      )}
                    </div>
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Machined keyboard footer */}
        <div className="owca-seam-t flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-elevated)]/60 px-4 py-2 font-mono-tabular text-[10.5px] text-[var(--muted)] sm:px-5">
          <span>↑↓ navigate · ↵ run · esc close</span>
          <span>{keyLabel('⌘K palette · ⌘P projects · ⌘O threads · ⌘/ shortcuts')}</span>
        </div>
      </div>
    </div>
  );
}
