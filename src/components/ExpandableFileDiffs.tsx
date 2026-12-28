import { useEffect, useMemo, useState } from 'react';
import {
  splitUnifiedDiffByFile,
  type DiffFileSection,
  type DiffLineKind,
} from '../engine/diffView';
import type { TouchedFileStat } from '../engine/workGraph';

interface ExpandableFileDiffsProps {
  nodeId: string;
  files: readonly TouchedFileStat[];
  diff?: string;
  autoExpandFirst?: boolean;
  highlightPaths?: readonly string[];
}

interface MergedFileEntry {
  path: string;
  added?: number;
  removed?: number;
  section: DiffFileSection | null;
}

function lineClass(kind: DiffLineKind): string {
  switch (kind) {
    case 'add':
      return 'bg-emerald-500/12 text-[var(--ink)]';
    case 'del':
      return 'bg-red-500/12 text-[var(--danger)]';
    case 'hunk':
      return 'bg-[var(--bg-hover)] text-[var(--muted)]';
    case 'file':
      return 'font-medium text-[var(--muted)]';
    default:
      return 'text-[var(--ink-secondary)]';
  }
}

function pathMatchesHighlight(filePath: string, highlightPaths?: readonly string[]): boolean {
  if (!highlightPaths || highlightPaths.length === 0) return false;
  const norm = filePath.replace(/^\.?\//, '').toLowerCase();
  return highlightPaths.some((hp) => {
    const h = hp.replace(/^\.?\//, '').toLowerCase();
    return norm === h || norm.endsWith(`/${h}`) || h.endsWith(`/${norm}`);
  });
}

export function ExpandableFileDiffs({
  nodeId,
  files,
  diff,
  autoExpandFirst = false,
  highlightPaths,
}: ExpandableFileDiffsProps) {
  const sections = useMemo(
    () => splitUnifiedDiffByFile(diff || '', files[0]?.path || 'Changes'),
    [diff, files]
  );

  const merged = useMemo<MergedFileEntry[]>(() => {
    const byPath = new Map<string, DiffFileSection>();
    for (const sec of sections) {
      byPath.set(sec.path, sec);
    }

    const usedPaths = new Set<string>();
    const list: MergedFileEntry[] = [];

    for (const f of files) {
      const exact = byPath.get(f.path);
      const suffixMatch =
        exact ||
        sections.find(
          (sec) =>
            !usedPaths.has(sec.path) &&
            (sec.path.endsWith(`/${f.path}`) || f.path.endsWith(`/${sec.path}`))
        ) ||
        null;
      if (suffixMatch) usedPaths.add(suffixMatch.path);
      list.push({
        path: f.path,
        added: f.added ?? suffixMatch?.additions,
        removed: f.removed ?? suffixMatch?.deletions,
        section: suffixMatch,
      });
    }

    for (const sec of sections) {
      if (!usedPaths.has(sec.path)) {
        list.push({
          path: sec.path,
          added: sec.additions,
          removed: sec.deletions,
          section: sec,
        });
      }
    }

    return list;
  }, [files, sections]);

  const highlightKey = highlightPaths ? highlightPaths.join('|') : '';
  const [expandedPaths, setExpandedPaths] = useState<Record<string, boolean>>({});
  const [wrapLines, setWrapLines] = useState(false);

  // Reset expansion cleanly when switching nodes; auto-expand highlighted colliding files or first diffed file
  useEffect(() => {
    const next: Record<string, boolean> = {};
    if (highlightPaths && highlightPaths.length > 0) {
      for (const item of merged) {
        if (pathMatchesHighlight(item.path, highlightPaths)) {
          next[item.path] = true;
        }
      }
    }
    if (autoExpandFirst && Object.keys(next).length === 0) {
      const firstWithDiff = merged.find((item) => item.section !== null);
      if (firstWithDiff) next[firstWithDiff.path] = true;
    }
    setExpandedPaths(next);
  }, [autoExpandFirst, highlightKey, nodeId, merged.length]);

  if (merged.length === 0) return null;

  const diffableCount = merged.filter((m) => m.section !== null).length;
  const expandedDiffCount = merged.filter((m) => m.section && expandedPaths[m.path]).length;
  const allDiffsExpanded = diffableCount > 0 && expandedDiffCount === diffableCount;

  const togglePath = (filePath: string) => {
    setExpandedPaths((prev) => ({ ...prev, [filePath]: !prev[filePath] }));
  };

  const handleToggleAll = () => {
    if (allDiffsExpanded) {
      setExpandedPaths({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const item of merged) {
      if (item.section) next[item.path] = true;
    }
    setExpandedPaths(next);
  };

  return (
    <div data-testid="expandable-file-diffs" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--muted)]">
          <span>Changed files</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">{merged.length}</span>
        </div>
        {diffableCount > 0 && (
          <div className="flex items-center gap-2 text-[11px]">
            <button
              type="button"
              data-testid="diff-wrap-all-toggle"
              aria-pressed={wrapLines}
              onClick={() => setWrapLines((v) => !v)}
              className="whitespace-nowrap text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              {wrapLines ? 'Unwrap' : 'Wrap'}
            </button>
            {diffableCount > 1 && (
              <>
                <span className="text-[var(--border)]" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  data-testid="diff-expand-all-btn"
                  onClick={handleToggleAll}
                  className="whitespace-nowrap text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {allDiffsExpanded ? 'Collapse all' : 'Expand all'}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="divide-y divide-[var(--border)] overflow-hidden rounded-[8px] border border-[var(--border)] bg-[var(--bg)]">
        {merged.map((item) => {
          const isOpen = Boolean(expandedPaths[item.path]);
          const isHighlighted = pathMatchesHighlight(item.path, highlightPaths);
          const hasPatch = item.section !== null;
          const visibleLines = item.section
            ? item.section.lines.filter(
                (l) =>
                  !(
                    l.kind === 'file' &&
                    (l.text.startsWith('diff --git ') ||
                      l.text.startsWith('--- ') ||
                      l.text.startsWith('+++ '))
                  )
              )
            : [];

          return (
            <div key={item.path} data-testid={`diff-file-row-${item.path}`}>
              <button
                type="button"
                aria-expanded={isOpen}
                aria-label={`${isOpen ? 'Collapse' : 'Expand'} diff for ${item.path}`}
                data-testid={`diff-file-toggle-${item.path}`}
                onClick={() => togglePath(item.path)}
                className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer ${
                  isHighlighted ? 'bg-[var(--warning)]/8' : ''
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11.5px] text-[var(--ink)]">
                  <span
                    aria-hidden="true"
                    className={`inline-block w-3 text-center text-[10px] text-[var(--muted)] transition-transform ${
                      isOpen ? 'rotate-90' : ''
                    }`}
                  >
                    ▸
                  </span>
                  <span className="truncate">{item.path}</span>
                  {isHighlighted && (
                    <span className="shrink-0 rounded-[4px] border border-[var(--warning)]/55 px-1 py-0 text-[9.5px] text-[var(--warning)]">
                      shared
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                  {item.added !== undefined && item.added > 0 && (
                    <span className="text-[#2E6B4E] dark:text-[#58A87F]">+{item.added}</span>
                  )}
                  {item.removed !== undefined && item.removed > 0 && (
                    <span className="text-[var(--danger)]">-{item.removed}</span>
                  )}
                  {item.added === undefined && item.removed === undefined && (
                    <span className="text-[var(--muted)]">{hasPatch ? 'patch' : 'noted'}</span>
                  )}
                </span>
              </button>

              {isOpen && (
                <div
                  data-testid={`diff-file-body-${item.path}`}
                  className="border-t border-[var(--border)]/80 bg-[var(--bg-subtle)]"
                >
                  {hasPatch && visibleLines.length > 0 ? (
                    <div className="max-h-[260px] overflow-auto py-1.5 font-mono text-[11.5px] leading-[1.48]">
                      {visibleLines.map((line, idx) => (
                        <div
                          key={idx}
                          className={`${
                            wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                          } px-3 ${lineClass(line.kind)}`}
                        >
                          {line.text || ' '}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="px-3 py-2 text-[11.5px] text-[var(--muted)]">
                      File stat recorded without an inline patch hunk yet.
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
