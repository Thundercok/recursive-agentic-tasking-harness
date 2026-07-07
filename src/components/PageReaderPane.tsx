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
        className="rounded px-0.5 bg-[color-mix(in_srgb,var(--mint)_65%,transparent)] text-[var(--ink)]"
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
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-label="Trình đọc trang tài liệu">
      <button
        type="button"
        aria-label="Đóng trình đọc trang"
        onClick={onClose}
        className="fixed inset-0 bg-[color-mix(in_srgb,var(--ink)_26%,transparent)] backdrop-blur-[2px]"
      />

      <aside
        data-testid="page-reader-pane"
        className="panel-reveal relative z-10 flex h-full w-full max-w-[440px] flex-col border-l-[2px] border-[var(--line)] bg-[var(--paper)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-2 border-b border-[var(--hairline)] px-5 py-4">
          <div className="min-w-0">
            <div className="truncate font-hand text-[22px] leading-tight text-[var(--ink)]">
              {doc.name}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono-tabular text-xs text-[var(--muted)]">
              <span>Trang {currentPage.pageNumber}</span>
              <span aria-hidden="true">·</span>
              <span>
                {pageIdx + 1}/{doc.pages.length} trang đã trích
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng trình đọc trang"
            className="rat-hand-btn h-8 w-8 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Page Navigation */}
        <div className="flex items-center justify-between border-b border-[var(--hairline)] px-4 py-2.5">
          <button
            type="button"
            disabled={!prevPage}
            onClick={() => prevPage && onChangePage(prevPage.pageNumber)}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--ink)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>Trước</span>
          </button>

          <div className="flex items-center gap-1">
            {doc.pages.map((p) => (
              <button
                key={p.pageNumber}
                type="button"
                onClick={() => onChangePage(p.pageNumber)}
                aria-label={`Chuyển đến trang ${p.pageNumber}`}
                className={`h-6 min-w-6 rounded-md px-1.5 font-mono-tabular text-[11px] transition-colors ${
                  p.pageNumber === currentPage.pageNumber
                    ? 'bg-[var(--accent)] font-semibold text-[var(--accent-fg)]'
                    : 'text-[var(--muted)] hover:bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] hover:text-[var(--ink)]'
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
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--ink)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] disabled:opacity-40"
          >
            <span>Sau</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Page Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {currentPage.heading && (
            <h3 className="mb-3 font-hand text-[20px] leading-snug text-[var(--accent)]">
              {currentPage.heading}
            </h3>
          )}
          <div className="whitespace-pre-wrap text-[14px] leading-[1.72] text-[var(--ink)]">
            {renderHighlightedText(currentPage.text, highlightTerms)}
          </div>
        </div>

        {/* Direct Page Actions */}
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--hairline)] px-4 py-3 font-hand">
          <button
            type="button"
            onClick={() => onAskAboutPage(doc, currentPage.pageNumber)}
            className="rat-hand-btn px-3 py-1 text-[14.5px]"
          >
            <MessageSquare className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>hỏi trang này</span>
          </button>
          <button
            type="button"
            onClick={() => onTranslatePage(currentPage.text, doc.name, currentPage.pageNumber)}
            className="rat-hand-btn px-3 py-1 text-[14.5px]"
          >
            <Languages className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>dịch</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onSaveExcerpt(
                doc.name,
                currentPage.pageNumber,
                currentPage.heading || `${doc.name} · trang ${currentPage.pageNumber}`,
                currentPage.text
              )
            }
            className="rat-hand-btn px-3 py-1 text-[14.5px]"
          >
            <BookmarkPlus className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>lưu trích đoạn</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
