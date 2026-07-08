import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Play, Search, X } from 'lucide-react';
import {
  KEYBOARD_SHORTCUTS,
  SHORTCUT_CATEGORIES,
  filterKeyboardShortcuts,
  groupKeyboardShortcuts,
  isApplePlatform,
  matchShortcutFromKeyEvent,
  type ShortcutActionId,
  type ShortcutFilterCategory,
} from '../engine/keyboardShortcuts';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
  onTriggerAction: (actionId: ShortcutActionId) => void;
}

export function KeyboardShortcutsModal({
  open,
  onClose,
  onTriggerAction,
}: KeyboardShortcutsModalProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ShortcutFilterCategory>('all');
  const [platformMode, setPlatformMode] = useState<'mac' | 'pc'>(() =>
    typeof navigator !== 'undefined' && !isApplePlatform(navigator.platform) ? 'pc' : 'mac'
  );
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setCategory('all');
    setHighlightedId(null);
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Live key-combo spotlight while modal is open (Esc / ⌘/ handled globally or here)
  useEffect(() => {
    if (!open) return;

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === '/') {
        e.preventDefault();
        onClose();
        return;
      }

      // Don't hijack plain typing inside the search input; only spotlight modifier combos or when search isn't focused
      const isTypingInSearch = document.activeElement === searchInputRef.current;
      if (isTypingInSearch && !mod && !(e.shiftKey && e.key === 'Tab')) {
        return;
      }

      const matched = matchShortcutFromKeyEvent(KEYBOARD_SHORTCUTS, {
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
      });

      if (matched) {
        e.preventDefault();
        setCategory('all');
        setQuery('');
        setHighlightedId(matched.id);
        if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => setHighlightedId(null), 1600);
        window.requestAnimationFrame(() => {
          const el = listRef.current?.querySelector<HTMLElement>(
            `[data-testid="shortcut-row-${matched.id}"]`
          );
          el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const filtered = useMemo(
    () => filterKeyboardShortcuts(KEYBOARD_SHORTCUTS, query, category),
    [query, category]
  );

  const grouped = useMemo(() => groupKeyboardShortcuts(filtered), [filtered]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts reference"
      data-testid="keyboard-shortcuts-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="agent-p-backdrop-fade fixed inset-0 z-50 flex items-start justify-center bg-[rgba(11,18,21,0.42)] px-3 pt-[7vh] pb-6 backdrop-blur-[2px] sm:px-6 sm:pt-[9vh]"
    >
      <div className="agent-p-paper-sheet agent-p-popover-in relative flex max-h-[82vh] w-full max-w-[668px] flex-col overflow-hidden rounded-2xl">
        <div className="owca-brushed-bar flex flex-wrap items-center justify-between gap-2.5 px-5 py-3.5">
          <div className="flex min-w-0 items-baseline gap-2.5">
            <Keyboard className="h-4 w-4 shrink-0 self-center text-[#ffd180]" aria-hidden="true" />
            <h2 className="font-display text-[17px] font-bold leading-none text-[#faf8f0] drop-shadow-[0_1px_0_rgba(6,40,40,0.65)]">
              Keyboard Shortcuts
            </h2>
            <span className="hidden font-mono-tabular text-[11px] text-[#c2f2ec] sm:inline">
              · {KEYBOARD_SHORTCUTS.length} bindings
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Machined Mac / Win rocker toggle */}
            <div
              role="group"
              aria-label="Keycap layout"
              className="owca-rocker-track inline-flex items-center font-mono-tabular text-[11px]"
            >
              <button
                type="button"
                data-testid="shortcuts-platform-mac"
                aria-pressed={platformMode === 'mac'}
                onClick={() => setPlatformMode('mac')}
                className={`rounded-[5px] px-2 py-0.5 font-bold transition-all cursor-pointer ${
                  platformMode === 'mac'
                    ? 'owca-rocker-thumb'
                    : 'hover:text-white'
                }`}
              >
                ⌘ Mac
              </button>
              <button
                type="button"
                data-testid="shortcuts-platform-pc"
                aria-pressed={platformMode === 'pc'}
                onClick={() => setPlatformMode('pc')}
                className={`rounded-[5px] px-2 py-0.5 font-bold transition-all cursor-pointer ${
                  platformMode === 'pc'
                    ? 'owca-rocker-thumb'
                    : 'hover:text-white'
                }`}
              >
                Ctrl
              </button>
            </div>

            <button
              type="button"
              data-testid="shortcuts-close-btn"
              onClick={onClose}
              aria-label="Close keyboard shortcuts"
              className="agent-p-sticker-btn h-8 gap-1 px-2.5 font-mono-tabular text-[11px]"
            >
              <span>esc</span>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Search & Interactive Category Tabs */}
        <div className="owca-seam-b space-y-2.5 bg-[var(--bg-elevated)]/55 px-4 py-3 sm:px-5">
          <div className="owca-recessed-slot flex items-center gap-2 px-3 py-2 focus-within:border-[var(--accent)]">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter shortcuts by key, action, or feature (e.g. race, ⌘K, decide)…"
              aria-label="Filter keyboard shortcuts"
              data-testid="shortcuts-search-input"
              className="w-full bg-transparent text-[13.5px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear filter"
                className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div
            role="tablist"
            aria-label="Shortcut categories"
            className="flex items-center gap-1 overflow-x-auto pb-0.5"
          >
            <div className="owca-rocker-track inline-flex items-center gap-0.5">
              {SHORTCUT_CATEGORIES.map((tab) => {
                const active = category === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`shortcuts-cat-${tab.id}`}
                    onClick={() => setCategory(tab.id)}
                    className={`shrink-0 rounded-[5px] px-3 py-1 text-[11.5px] font-semibold transition-all whitespace-nowrap cursor-pointer ${
                      active
                        ? 'owca-rocker-thumb text-[var(--ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Grouped Interactive Shortcut Rows */}
        <div
          ref={listRef}
          data-testid="shortcuts-list"
          className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5"
        >
          {grouped.length === 0 ? (
            <div className="py-10 text-center">
              <p className="font-display text-[15px] font-semibold text-[var(--ink)]">
                No matching shortcuts found
              </p>
              <p className="mt-1 text-[12.5px] text-[var(--muted)]">
                Try clearing your filter or switching to the All category.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {grouped.map((group) => (
                <section key={group.category} aria-label={group.label} className="space-y-1">
                  <h3 className="pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] leading-none text-[var(--accent)]">
                    {group.label}
                  </h3>
                  <div className="divide-y divide-[var(--border)]/70">
                    {group.items.map((item) => {
                      const displayKeys =
                        platformMode === 'pc' && item.pcKeys ? item.pcKeys : item.keys;
                      const isHighlighted = highlightedId === item.id;

                      return (
                        <div
                          key={item.id}
                          data-testid={`shortcut-row-${item.id}`}
                          data-highlighted={isHighlighted ? 'true' : 'false'}
                          className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl px-2.5 py-2.5 transition-colors sm:flex-nowrap ${
                            isHighlighted
                              ? 'agent-p-shortcut-row--highlighted'
                              : 'hover:bg-[var(--bg-elevated)]/65'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="text-[13.5px] font-medium text-[var(--ink)]">
                                {item.title}
                              </span>
                              {item.context && (
                                <span className="text-[11.5px] text-[var(--muted)]">
                                  · {item.context}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-[12px] leading-snug text-[var(--muted)]">
                              {item.description}
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            <div
                              className="flex items-center gap-1"
                              aria-label={`Shortcut ${displayKeys.join(' ')}`}
                            >
                              {displayKeys.map((k, kIdx) =>
                                k === '–' ? (
                                  <span
                                    key={`${item.id}-sep-${kIdx}`}
                                    aria-hidden="true"
                                    className="font-mono-tabular text-[11px] text-[var(--muted)]"
                                  >
                                    –
                                  </span>
                                ) : (
                                  <kbd
                                    key={`${item.id}-key-${kIdx}`}
                                    className="agent-p-shortcut-keycap font-mono-tabular"
                                  >
                                    {k}
                                  </kbd>
                                )
                              )}
                            </div>

                            {item.actionId && (
                              <button
                                type="button"
                                data-testid={`shortcut-run-${item.id}`}
                                onClick={() => {
                                  onClose();
                                  onTriggerAction(item.actionId!);
                                }}
                                aria-label={`${item.actionLabel ?? 'Run'} ${item.title}`}
                                title={`Run: ${item.title}`}
                                className="agent-p-sticker-btn h-7 gap-1 px-2.5 text-[11.5px] whitespace-nowrap"
                              >
                                <Play className="h-2.5 w-2.5 text-[var(--accent)]" />
                                <span>{item.actionLabel ?? 'Run'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>

        {/* Machined Footer */}
        <div className="owca-seam-t flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-elevated)]/60 px-4 py-2.5 font-mono-tabular text-[11px] text-[var(--muted)] sm:px-5">
          <span>
            Press {platformMode === 'mac' ? '⌘/' : 'Ctrl+/'} anytime · Press any combo to spotlight
          </span>
          <span>
            {filtered.length} of {KEYBOARD_SHORTCUTS.length}
          </span>
        </div>
      </div>
    </div>
  );
}
