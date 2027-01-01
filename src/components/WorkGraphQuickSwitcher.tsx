import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  searchQuickJumpEntries,
  type QuickJumpEntry,
  type QuickJumpKind,
} from '../engine/workGraphQuickJump';
import { formatShortcutLabel } from '../engine/keyboardShortcuts';

interface WorkGraphQuickSwitcherProps {
  open: boolean;
  entries: readonly QuickJumpEntry[];
  activeRepoId: string;
  onSelect: (entry: QuickJumpEntry) => void;
  onClose: () => void;
}

const KIND_LABELS: Record<QuickJumpKind, string> = {
  repo: 'Repo',
  node: 'Chat',
  file: 'File',
  artifact: 'Doc',
  subsystem: 'Map',
  command: 'Cmd',
};

function dotColor(entry: QuickJumpEntry): string | null {
  if (entry.collision) return 'var(--warning)';
  if (entry.kind !== 'node') return null;
  switch (entry.status) {
    case 'needs_you':
      return 'var(--accent)';
    case 'running':
      return 'var(--ok)';
    case 'red':
      return 'var(--danger)';
    case 'queued':
      return 'var(--warning)';
    default:
      return 'var(--muted)';
  }
}

export function WorkGraphQuickSwitcher({
  open,
  entries,
  activeRepoId,
  onSelect,
  onClose,
}: WorkGraphQuickSwitcherProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const results = useMemo(
    () => searchQuickJumpEntries(entries, query, activeRepoId, 24),
    [activeRepoId, entries, query]
  );

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    setActiveIndex((cur) => {
      if (results.length === 0) return 0;
      return Math.min(cur, results.length - 1);
    });
  }, [results.length]);

  if (!open) return null;

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (results.length === 0 ? 0 : (i + 1) % results.length));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) =>
        results.length === 0 ? 0 : (i - 1 + results.length) % results.length
      );
      return;
    }
    if (e.key === 'Enter' && results[activeIndex]) {
      e.preventDefault();
      onSelect(results[activeIndex]);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Jump to a project, chat or file"
      data-testid="workgraph-quick-switcher"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-60 flex items-start justify-center bg-black/28 px-4 pt-[11vh]"
    >
      <div className="flex w-full max-w-[560px] flex-col overflow-hidden rounded-[12px] border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)] shadow-[0_18px_48px_rgba(20,20,19,0.18)]">
        {/* Search Bar */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-4 py-3">
          <span className="font-mono text-[11px] text-[var(--muted)]" aria-hidden="true">
            {formatShortcutLabel('⌘K')}
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="wg-quick-switcher-list"
            aria-label="Jump to a project, chat, file or part"
            data-testid="quick-switcher-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Jump to repo, chat, file, .docx/.pdf doc, or command…"
            className="w-full bg-transparent text-[14px] text-[var(--ink)] placeholder:text-[var(--muted)] outline-none focus:outline-none focus-visible:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick switcher"
            className="rounded-[5px] border border-[var(--border)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
          >
            Esc
          </button>
        </div>

        {/* Result List */}
        <div
          id="wg-quick-switcher-list"
          role="listbox"
          className="max-h-[360px] overflow-y-auto p-1.5"
        >
          {results.length === 0 ? (
            <div className="px-3 py-8 text-center text-[12.5px] text-[var(--muted)]">
              No matching repos, nodes, files, or subsystems.
            </div>
          ) : (
            results.map((entry, idx) => {
              const isSelected = idx === activeIndex;
              const dot = dotColor(entry);
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-testid={`quick-jump-item-${entry.id}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => onSelect(entry)}
                  className={`flex w-full items-center justify-between gap-3 rounded-[8px] px-3 py-2 text-left transition-colors cursor-pointer ${
                    isSelected ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="w-[38px] shrink-0 font-mono text-[11px] uppercase tracking-wide text-[var(--muted)]">
                      {KIND_LABELS[entry.kind]}
                    </span>
                    {dot && (
                      <span
                        className="inline-block h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: dot }}
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div
                        className={`truncate text-[12.5px] font-medium text-[var(--ink)] ${
                          entry.kind === 'file' ? 'font-mono text-[12.5px]' : ''
                        }`}
                      >
                        {entry.title}
                      </div>
                      <div className="truncate text-[12.5px] text-[var(--muted)]">
                        {entry.subtitle}
                      </div>
                    </div>
                  </div>
                  {entry.badge && (
                    <span
                      className={`shrink-0 rounded-[5px] border px-1.5 py-0.5 font-mono text-[11px] ${
                        entry.collision
                          ? 'border-[var(--warning)]/60 bg-[var(--bg)] text-[var(--warning)]'
                          : entry.status === 'needs_you'
                            ? 'border-[var(--accent)]/50 bg-[var(--accent-subtle)] text-[var(--accent)]'
                            : 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--muted)]'
                      }`}
                    >
                      {entry.badge}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        {/* Footer Hint */}
        <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-2 font-mono text-[11px] text-[var(--muted)]">
          <span>↑↓ navigate · ↵ jump &amp; zoom</span>
          <span>0 tokens</span>
        </div>
      </div>
    </div>
  );
}
