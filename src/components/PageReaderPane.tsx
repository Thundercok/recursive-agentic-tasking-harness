import {
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  Languages,
  MessageSquare,
  X,
} from 'lucide-react';
import type { WorkspaceDocument } from '../types';
import { foldVietnamese } from '../engine/hybridSearch';

interface PageReaderPaneProps {
  document: WorkspaceDocument;
  pageNumber: number;
  highlightTerms: string[];
  onChangePage: (pageNumber: number) => void;
  onClose: () => void;
  onAskAboutPage: (doc: WorkspaceDocument, pageNumber: number) => void;
  onTranslatePage: (text: string, docName: string, pageNumber: number) => void;
  onSaveExcerpt: (docName: string, pageNumber: number, heading: string, text: string) => void;
}

function renderHighlightedText(text: string, terms: string[]) {
  const cleanTerms = Array.from(
    new Set(
      terms
        .flatMap((t) => t.split(/\s+/))
        .map((t) => foldVietnamese(t.trim()))
        .filter((t) => t.length >= 3)
    )
  );
  if (cleanTerms.length === 0) return text;

  const words = text.split(/(\s+)/);
  return words.map((token, idx) => {
    const folded = foldVietnamese(token);
    const matched = cleanTerms.some((term) => folded.includes(term));
    if (!matched) return <span key={idx}>{token}</span>;
    return (
      <mark
        key={idx}
        className="rounded-xs bg-[var(--accent-subtle)] px-0.5 text-[var(--ink)] ring-1 ring-[var(--accent)]/35"
      >
        {token}
      </mark>
    );
  });
}

export function PageReaderPane({
  document: doc,
  pageNumber,
  highlightTerms,
  onChangePage,
  onClose,
  onAskAboutPage,
  onTranslatePage,
  onSaveExcerpt,
}: PageReaderPaneProps) {
  const pageIdx = Math.max(
    0,
    doc.pages.findIndex((p) => p.pageNumber === pageNumber)
  );
  const currentPage = doc.pages[pageIdx] ?? doc.pages[0];
  const prevPage = pageIdx > 0 ? doc.pages[pageIdx - 1] : null;
  const nextPage = pageIdx < doc.pages.length - 1 ? doc.pages[pageIdx + 1] : null;

  if (!currentPage) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Document page reader"
    >
      <button
        type="button"
        aria-label="Close page reader"
        onClick={onClose}
        className="fixed inset-0 bg-[rgba(11,18,21,0.42)] backdrop-blur-[2px]"
      />

      <aside
        data-testid="page-reader-pane"
        className="agent-p-sheet workspace-fade-in relative z-10 flex h-full w-full max-w-[460px] flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate font-display text-[15.5px] font-semibold text-[var(--ink)]">
              {doc.name}
            </h2>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono-tabular text-[11.5px] text-[var(--muted)]">
              <span>Page {currentPage.pageNumber}</span>
              <span aria-hidden="true">·</span>
              <span>
                {pageIdx + 1} / {doc.pages.length} indexed
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close page reader"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Page Navigation */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-sidebar)] px-4 py-2">
          <button
            type="button"
            disabled={!prevPage}
            onClick={() => prevPage && onChangePage(prevPage.pageNumber)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>Prev</span>
          </button>

          <div className="flex max-w-[260px] items-center gap-1 overflow-x-auto">
            {doc.pages.slice(0, 12).map((p) => (
              <button
                key={p.pageNumber}
                type="button"
                onClick={() => onChangePage(p.pageNumber)}
                aria-label={`Jump to page ${p.pageNumber}`}
                className={`h-6 min-w-6 shrink-0 rounded-md px-1.5 font-mono-tabular text-[11px] transition-colors cursor-pointer ${
                  p.pageNumber === currentPage.pageNumber
                    ? 'bg-[var(--accent)] font-medium text-[var(--accent-fg)]'
                    : 'text-[var(--muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)]'
                }`}
              >
                {p.pageNumber}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={!nextPage}
            onClick={() => nextPage && onChangePage(nextPage.pageNumber)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--ink)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            <span>Next</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Page Content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {currentPage.heading && (
            <h3 className="mb-3 text-[14px] font-semibold text-[var(--ink)]">
              {currentPage.heading}
            </h3>
          )}
          <div className="whitespace-pre-wrap text-[13.5px] leading-[1.7] text-[var(--ink-secondary)]">
            {renderHighlightedText(currentPage.text, highlightTerms)}
          </div>
        </div>

        {/* Direct Page Actions */}
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] bg-[var(--bg-sidebar)]/70 px-4 py-3 text-[12px]">
          <button
            type="button"
            onClick={() => onAskAboutPage(doc, currentPage.pageNumber)}
            className="agent-p-hand-btn agent-p-hand-btn-primary px-3 py-1.5 text-[12px] font-medium"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>Ask about page</span>
          </button>
          <button
            type="button"
            onClick={() => onTranslatePage(currentPage.text, doc.name, currentPage.pageNumber)}
            className="agent-p-hand-btn px-3 py-1.5 text-[12px] font-medium"
          >
            <Languages className="h-3.5 w-3.5" />
            <span>Translate</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onSaveExcerpt(
                doc.name,
                currentPage.pageNumber,
                currentPage.heading || `${doc.name} · p.${currentPage.pageNumber}`,
                currentPage.text
              )
            }
            className="agent-p-hand-btn px-3 py-1.5 text-[12px] font-medium"
          >
            <BookmarkPlus className="h-3.5 w-3.5" />
            <span>Save excerpt</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
