import { useEffect, useMemo, useRef, useState } from 'react';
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
  suppressAutoFocus?: boolean;
  superviseMode?: boolean;
  onClose: () => void;
  onExecute: (item: PaletteItem) => void;
}

const SCOPE_TABS: Array<{ id: PaletteScope; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'projects', label: 'Projects' },
  { id: 'threads', label: 'Runs' },
  { id: 'lanes', label: 'Models' },
  { id: 'actions', label: 'Actions' },
];

const GROUP_ORDER: PaletteGroup[] = ['Actions', 'Tools', 'Agent Lanes', 'Threads', 'Projects'];

const GROUP_LABEL: Record<PaletteGroup, string> = {
  Actions: 'Actions',
  Tools: 'Settings',
  'Agent Lanes': 'Models',
  Threads: 'Runs',
  Projects: 'Projects',
};

function paletteOptionId(itemId: string): string {
  return `palette-option-${itemId.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

export function CommandPalette({
  open,
  initialScope,
  suppressAutoFocus = false,
  superviseMode = false,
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
    if (suppressAutoFocus) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 15);
    return () => window.clearTimeout(id);
  }, [open, initialScope, suppressAutoFocus]);

  // Ensure Escape always closes the palette even when suppressAutoFocus leaves the input unfocused
  useEffect(() => {
    if (!open) return;
    function onWindowKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [open, onClose]);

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
      buildInput.uiMode,
    ]
  );

  const filtered = useMemo(
    () => filterPaletteItems(allItems, query, scope),
    [allItems, query, scope]
  );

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
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-4 pt-[12vh]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex w-full max-w-[540px] flex-col overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--bg)] shadow-lg">
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-3.5 py-2.5">
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects, runs, models, or actions…"
            aria-label="Search commands, projects, runs, and models"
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
            className="w-full bg-transparent text-[16px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none sm:text-[14px]"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className={`${
              superviseMode ? 'min-h-[44px] px-3 text-[13px]' : 'h-7 px-2 text-[12px]'
            } rounded-[6px] text-[var(--muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer`}
          >
            Close
          </button>
        </div>

        <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border)] px-3 py-1.5">
          {SCOPE_TABS.map((tab) => {
            const active = scope === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`palette-scope-${tab.id}`}
                onClick={() => {
                  setScope(tab.id);
                  if (!suppressAutoFocus) {
                    inputRef.current?.focus();
                  }
                }}
                className={`${
                  superviseMode ? 'min-h-[44px] px-3 text-[13px]' : 'px-2.5 py-1 text-[12px]'
                } rounded-[6px] font-medium whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[var(--accent-subtle)] text-[var(--accent)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div
          ref={listRef}
          id="command-palette-results"
          role="listbox"
          aria-label="Command palette results"
          className="max-h-[50vh] overflow-y-auto p-2"
        >
          {orderedItems.length === 0 ? (
            <div className="px-4 py-8 text-center text-[13px] text-[var(--muted)]">
              No matching commands or runs.
            </div>
          ) : (
            orderedItems.map((item, idx) => {
              const showHeader = !query.trim() && item.group !== lastGroup;
              lastGroup = item.group;
              const selected = idx === clampedIdx;

              return (
                <div key={item.id}>
                  {showHeader && (
                    <div className="px-2.5 pt-2.5 pb-1 text-[12px] font-medium text-[var(--muted)] first:pt-1">
                      {GROUP_LABEL[item.group]}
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
                    className={`flex w-full items-center justify-between gap-3 rounded-[6px] px-2.5 ${
                      superviseMode ? 'min-h-[44px] py-2.5' : 'py-2'
                    } text-left cursor-pointer ${
                      selected
                        ? 'bg-[var(--accent-subtle)] text-[var(--ink)]'
                        : 'text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-[var(--ink)]">
                        {item.title}
                        {item.active ? ' (active)' : ''}
                      </div>
                      {item.subtitle && (
                        <div className="truncate text-[12px] text-[var(--muted)]">
                          {item.subtitle}
                        </div>
                      )}
                    </div>

                    {item.shortcut && (
                      <span className="shrink-0 text-[12px] text-[var(--muted)]">
                        {keyLabel(item.shortcut)}
                      </span>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
