import { ArrowUpRight, BookmarkPlus, Check, FileText } from 'lucide-react';
import { useState } from 'react';
import type { ModuleRenderProps } from '../types/moduleContract';
import type { SearchResultsData } from '../types/viewSpec';

export function SearchResultsView({ spec, emitAction }: ModuleRenderProps<SearchResultsData>) {
  const { query, hits, totalDocs, totalPages, answerSummary } = spec.data;
  const [savedKey, setSavedKey] = useState<string | null>(null);

  if (hits.length === 0) {
    return (
      <div className="space-y-3 text-sm text-slate-600 dark:text-[#9BA7B8]">
        <p>
          No grounded passages matched <span className="font-mono text-slate-900 dark:text-[#E6EDF3]">{query}</span> across{' '}
          <span className="font-mono tabular-nums">{totalDocs}</span> document(s) ({totalPages} pages).
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => emitAction({ type: 'run_command', label: 'List indexed papers', command: ['papers'] })}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
          >
            List indexed documents
          </button>
          <button
            type="button"
            onClick={() =>
              emitAction({
                type: 'escalate_harness',
                label: 'Escalate to heavy reasoning harness',
                chatMessage: `/harness ${query}`,
              })
            }
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
          >
            Escalate to harness
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {answerSummary && (
        <div className="space-y-2.5 pb-4 border-b border-slate-200 dark:border-[#222A38]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-[#E6EDF3]">
              {answerSummary.title}
            </h4>
            {answerSummary.verification && (
              <span
                className={`text-xs font-mono tabular-nums ${
                  answerSummary.verification.passed
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {answerSummary.verification.passed ? 'verified' : 'partial match'} ·{' '}
                {Math.round(answerSummary.verification.matchRatio * 100)}% overlap
              </span>
            )}
          </div>

          <ul className="space-y-1.5 text-sm text-slate-700 dark:text-[#C9D3DF]">
            {answerSummary.bullets.map((b, idx) => (
              <li key={idx} className="leading-relaxed">
                <span className="font-medium text-slate-900 dark:text-[#E6EDF3]">{b.term}:</span>{' '}
                <span>{b.detail}</span>
              </li>
            ))}
          </ul>

          {answerSummary.primaryCitation && (
            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
              <button
                type="button"
                onClick={() =>
                  emitAction({
                    type: 'open_document',
                    label: `Open ${answerSummary.primaryCitation!.docName} p.${answerSummary.primaryCitation!.pageNumber}`,
                    docId: answerSummary.primaryCitation!.docId,
                    pageNumber: answerSummary.primaryCitation!.pageNumber,
                    highlightTerms: answerSummary.primaryCitation!.matchedTerms,
                  })
                }
                className="inline-flex items-center gap-1.5 font-mono text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
              >
                <FileText className="h-3.5 w-3.5" />
                {answerSummary.primaryCitation.docName} · p.{answerSummary.primaryCitation.pageNumber}
                <ArrowUpRight className="h-3 w-3" />
              </button>

              <button
                type="button"
                onClick={() => {
                  const key = `ans-${answerSummary.title}`;
                  setSavedKey(key);
                  emitAction({
                    type: 'save_note',
                    label: 'Save cited answer to notes',
                    note: {
                      title: answerSummary.title,
                      body: answerSummary.bullets.map((b) => `- ${b.term}: ${b.detail}`).join('\n'),
                      sourceDocId: answerSummary.primaryCitation?.docId,
                      sourceDocName: answerSummary.primaryCitation?.docName,
                      sourcePage: answerSummary.primaryCitation?.pageNumber,
                      tags: ['citation', 'qa'],
                    },
                  });
                }}
                className="inline-flex items-center gap-1 text-slate-600 dark:text-[#9BA7B8] hover:text-slate-900 dark:hover:text-[#E6EDF3] transition-colors whitespace-nowrap shrink-0"
              >
                {savedKey === `ans-${answerSummary.title}` ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                    Saved to notes
                  </>
                ) : (
                  <>
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    Save note
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs text-slate-500 dark:text-[#7F8C9F] pb-1">
          <span>Hybrid retrieval hits (BM25 + RRF)</span>
          <span className="font-mono tabular-nums">
            {hits.length} / {totalPages} pages
          </span>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-[#222A38] border-t border-slate-200 dark:border-[#222A38]">
          {hits.map((hit) => {
            const hitKey = `${hit.docId}-p${hit.pageNumber}`;
            return (
              <div
                key={hitKey}
                className="py-3 flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        emitAction({
                          type: 'open_document',
                          label: `Read ${hit.docName} page ${hit.pageNumber}`,
                          docId: hit.docId,
                          pageNumber: hit.pageNumber,
                          highlightTerms: hit.matchedTerms,
                        })
                      }
                      className="font-medium text-slate-900 dark:text-[#E6EDF3] hover:text-blue-600 dark:hover:text-blue-400 transition-colors text-left truncate"
                    >
                      {hit.docName}
                    </button>
                    <span className="text-slate-400 dark:text-[#556275]" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-[#9BA7B8]">
                      p.{hit.pageNumber}
                    </span>
                    {hit.heading && (
                      <>
                        <span className="text-slate-400 dark:text-[#556275]" aria-hidden="true">·</span>
                        <span className="text-slate-500 dark:text-[#7F8C9F] truncate">{hit.heading}</span>
                      </>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-slate-600 dark:text-[#9BA7B8]">
                    {hit.snippet}
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0 sm:pl-4 pt-1 sm:pt-0">
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#7F8C9F]">
                    {Math.round(hit.score * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      emitAction({
                        type: 'open_document',
                        label: `Open ${hit.docName} p.${hit.pageNumber}`,
                        docId: hit.docId,
                        pageNumber: hit.pageNumber,
                        highlightTerms: hit.matchedTerms,
                      })
                    }
                    className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-[#2A3446] text-slate-800 dark:text-[#E6EDF3] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
                  >
                    Open page
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
