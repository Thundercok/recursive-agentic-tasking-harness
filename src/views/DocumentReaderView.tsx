import { BookmarkPlus, Check, ChevronLeft, ChevronRight, MessageSquare } from 'lucide-react';
import { useState } from 'react';
import type { ModuleRenderProps } from '../types/moduleContract';
import type { DocumentReaderData } from '../types/viewSpec';

function renderHighlightedText(text: string, terms: string[]) {
  if (!terms || terms.length === 0) return text;
  const escaped = terms
    .filter((t) => t.length >= 2)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escaped.length === 0) return text;

  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={idx}
        className="bg-blue-500/20 text-slate-950 dark:text-blue-200 px-0.5 rounded-xs"
      >
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

export function DocumentReaderView({ spec, host, emitAction }: ModuleRenderProps<DocumentReaderData>) {
  const doc = host.documents.find((d) => d.id === spec.data.docId) ?? host.documents[0];
  const [pageNum, setPageNum] = useState<number>(spec.data.pageNumber || 1);
  const [saved, setSaved] = useState(false);

  if (!doc) {
    return (
      <div className="text-sm text-slate-600 dark:text-[#9BA7B8]">
        Document is no longer in the local index. Drop a PDF, Markdown, or TXT file to read it here.
      </div>
    );
  }

  const clampedPageNum = Math.min(Math.max(1, pageNum), doc.pages.length);
  const page = doc.pages.find((p) => p.pageNumber === clampedPageNum) ?? doc.pages[0];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#222A38]">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3] truncate">
            {doc.name}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-[#7F8C9F] font-mono tabular-nums">
            <span>{doc.kind.toUpperCase()}</span>
            <span aria-hidden="true">·</span>
            <span>{Math.max(1, Math.round(doc.sizeBytes / 1024))} KB</span>
            <span aria-hidden="true">·</span>
            <span>
              Page {page.pageNumber} / {doc.pages.length}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            aria-label="Previous page"
            disabled={clampedPageNum <= 1}
            onClick={() => setPageNum((p) => Math.max(1, p - 1))}
            className="p-1.5 rounded border border-slate-200 dark:border-[#2A3446] text-slate-700 dark:text-[#C9D3DF] disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <span className="px-2 text-xs font-mono tabular-nums text-slate-700 dark:text-[#C9D3DF]">
            {page.pageNumber} / {doc.pages.length}
          </span>
          <button
            type="button"
            aria-label="Next page"
            disabled={clampedPageNum >= doc.pages.length}
            onClick={() => setPageNum((p) => Math.min(doc.pages.length, p + 1))}
            className="p-1.5 rounded border border-slate-200 dark:border-[#2A3446] text-slate-700 dark:text-[#C9D3DF] disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {page.heading && (
        <h4 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
          {page.heading}
        </h4>
      )}

      <div className="text-sm leading-7 text-slate-700 dark:text-[#C9D3DF] whitespace-pre-wrap bg-slate-50 dark:bg-[#0D1118] border border-slate-200 dark:border-[#1E2634] rounded-md p-4">
        {renderHighlightedText(page.text, spec.data.highlightTerms ?? [])}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          onClick={() => {
            setSaved(true);
            emitAction({
              type: 'save_note',
              label: `Save ${doc.name} p.${page.pageNumber} to notes`,
              note: {
                title: page.heading ?? `${doc.name} · Page ${page.pageNumber}`,
                body: page.text,
                sourceDocId: doc.id,
                sourceDocName: doc.name,
                sourcePage: page.pageNumber,
                tags: ['excerpt', doc.kind],
              },
            });
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
        >
          {saved ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <BookmarkPlus className="h-3.5 w-3.5" />}
          {saved ? 'Saved excerpt' : 'Save page as note'}
        </button>

        <button
          type="button"
          onClick={() =>
            emitAction({
              type: 'send_chat',
              label: `Ask about ${doc.name} p.${page.pageNumber}`,
              chatMessage: `Summarize key rules on page ${page.pageNumber} of ${doc.name}`,
            })
          }
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
        >
          <MessageSquare className="h-3.5 w-3.5" />
          Ask about this page
        </button>
      </div>
    </div>
  );
}
